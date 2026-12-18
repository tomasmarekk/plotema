//! Bounded, little-endian RIFF/WAVE for individual studio takes.
//! Ancillary chunks (including BWF and iXML) are opaque and never re-emitted.
use super::MAX_WAVE;
use crate::{Error::Invalid, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt::Write;

const ENVELOPE_BINS: usize = 256;
const GATE: f64 = 0.001; // −60 dBFS
const PCM: u16 = 1;
const FLOAT: u16 = 3;
const EXTENSIBLE: u16 = 0xfffe;
// Little-endian WAVE subformat GUID, after its first DWORD (the format code).
const GUID_TAIL: [u8; 12] = [0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Audio {
    pub(super) hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) clean_hash: Option<String>,
    pub(super) bytes: usize,
    pub(super) sample_rate: u32,
    pub(super) channels: u16,
    pub(super) bits: u16,
    pub(super) float: bool,
    pub(super) frames: usize,
    pub(super) duration_ms: u64,
    pub(super) peak: f64,
    pub(super) rms: f64,
    pub(super) full_scale: usize,
    pub(super) leading_ms: u64,
    pub(super) trailing_ms: u64,
    pub(super) silent: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) peaks: Vec<u8>,
}

struct Wave<'a> {
    rate: u32,
    channels: u16,
    container: u16,
    bits: u16,
    float: bool,
    // Keep an explicit channel mask even when zero (unspecified positions).
    mask: Option<u32>,
    data: &'a [u8],
    frames: usize,
}

fn word(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([data[offset], data[offset + 1]])
}

fn dword(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(data[offset..offset + 4].try_into().expect("checked header"))
}

fn parse(input: &[u8]) -> Result<Wave<'_>> {
    if !(12..=MAX_WAVE).contains(&input.len())
        || &input[..4] != b"RIFF"
        || &input[8..12] != b"WAVE"
        || dword(input, 4) as usize != input.len() - 8
    {
        return Err(Invalid("Expected a complete RIFF/WAVE file"));
    }

    let mut rest = &input[12..];
    let (mut format, mut samples, mut fact) = (None, None, None);
    while !rest.is_empty() {
        let (header, payload) = rest
            .split_at_checked(8)
            .ok_or(Invalid("Truncated WAV chunk header"))?;
        let size = dword(header, 4) as usize;
        // Consume padding separately. A length of u32::MAX cannot wrap on 32-bit hosts.
        let (chunk, tail) = payload
            .split_at_checked(size)
            .ok_or(Invalid("Truncated WAV chunk"))?;
        rest = tail.get(size % 2..).ok_or(Invalid("Missing WAV padding"))?;
        match &header[..4] {
            b"fmt " if format.is_none() => format = Some(chunk),
            b"data" if format.is_some() && samples.is_none() => samples = Some(chunk),
            b"fact" if fact.is_none() && size >= 4 => fact = Some(dword(chunk, 0)),
            b"fmt " | b"data" | b"fact" => return Err(Invalid("Ambiguous WAV layout")),
            b"LIST" if chunk.starts_with(b"wavl") => {
                return Err(Invalid("Segmented WAV is unsupported"));
            }
            _ => {}
        }
    }

    let fmt = format
        .filter(|f| f.len() >= 16)
        .ok_or(Invalid("Missing WAV format"))?;
    let data = samples
        .filter(|s| !s.is_empty())
        .ok_or(Invalid("Missing WAV samples"))?;
    let channels = word(fmt, 2);
    let rate = dword(fmt, 4);
    let container = word(fmt, 14);
    if !matches!(channels, 1 | 2)
        || !(8_000..=192_000).contains(&rate)
        || !matches!(container, 16 | 24 | 32)
    {
        return Err(Invalid(
            "Unsupported WAV channels, sample rate or bit depth",
        ));
    }

    let align = channels * (container / 8);
    if word(fmt, 12) != align
        || dword(fmt, 8) != rate * u32::from(align)
        || !data.len().is_multiple_of(usize::from(align))
    {
        return Err(Invalid("Inconsistent WAV frame size or byte rate"));
    }
    let frames = data.len() / usize::from(align);
    if fact.is_some_and(|count| count as usize != frames) {
        return Err(Invalid("Inconsistent WAV sample count"));
    }

    // Accept the common 16-byte legacy float header as well as WAVEFORMATEX.
    let (code, bits, mask) = match word(fmt, 0) {
        code @ (PCM | FLOAT) if fmt.len() == 16 || (fmt.len() == 18 && word(fmt, 16) == 0) => {
            (code, container, None)
        }
        EXTENSIBLE if fmt.len() >= 40 && usize::from(word(fmt, 16)) + 18 == fmt.len() => {
            let mask = dword(fmt, 20);
            if mask & !0x3ffff != 0
                || (mask != 0 && mask.count_ones() != u32::from(channels))
                || word(fmt, 26) != 0
                || fmt[28..40] != GUID_TAIL
            {
                return Err(Invalid("Unsupported WAV channel mask or subformat"));
            }
            (word(fmt, 24), word(fmt, 18), Some(mask))
        }
        _ => return Err(Invalid("Unsupported WAV encoding")),
    };
    match code {
        PCM if matches!(bits, 16 | 24 | 32) && bits <= container => {}
        FLOAT if bits == 32 && container == 32 => {}
        _ => return Err(Invalid("Unsupported WAV encoding or precision")),
    }

    Ok(Wave {
        rate,
        channels,
        container,
        bits,
        float: code == FLOAT,
        mask,
        data,
        frames,
    })
}

impl Wave<'_> {
    fn samples(&self) -> impl Iterator<Item = Result<f64>> {
        let width = usize::from(self.container / 8);
        let padding = (1_u32 << (32 - self.bits)) - 1;
        self.data.chunks_exact(width).map(move |bytes| {
            if self.float {
                let value = f32::from_bits(dword(bytes, 0));
                if !value.is_finite() {
                    return Err(Invalid("Non-finite WAV sample"));
                }
                return Ok(f64::from(value));
            }

            // Left-align in a signed word so the same scale covers 16/24/32-bit
            // interleaved PCM, including e.g. 24 valid bits in a 32-bit container.
            let mut word = [0; 4];
            word[4 - width..].copy_from_slice(bytes);
            let sample = i32::from_le_bytes(word);
            if sample as u32 & padding != 0 {
                return Err(Invalid("Nonzero WAV sample padding"));
            }
            Ok(f64::from(sample) / 2_147_483_648.0)
        })
    }

    fn ms(&self, frames: usize) -> u64 {
        let rate = u64::from(self.rate);
        (frames as u64 * 1_000 + rate / 2) / rate
    }
}

pub(super) fn analyze(input: &[u8]) -> Result<Audio> {
    let wave = parse(input)?;
    let mut peak = 0.0_f64;
    let mut squares = 0.0;
    let mut full_scale = 0;
    let mut first = wave.frames;
    let mut end = 0;
    let mut bins = vec![0.0_f64; ENVELOPE_BINS.min(wave.frames)];
    let upper_rail = if wave.float {
        1.0
    } else {
        1.0 - 1.0 / f64::from(1_u32 << (wave.bits - 1))
    };
    for (index, sample) in wave.samples().enumerate() {
        let sample = sample?;
        let amplitude = sample.abs();
        let frame = index / usize::from(wave.channels);
        let bin = frame * bins.len() / wave.frames;
        bins[bin] = bins[bin].max(amplitude);
        peak = peak.max(amplitude);
        squares += sample * sample;
        if sample <= -1.0 || sample >= upper_rail {
            full_scale += 1;
        }
        if amplitude >= GATE {
            first = first.min(frame);
            end = frame + 1;
        }
    }
    let mut hash = String::with_capacity(64);
    for byte in Sha256::digest(input) {
        write!(&mut hash, "{byte:02x}").expect("writing to a string cannot fail");
    }
    let duration_ms = wave.ms(wave.frames).max(1);
    Ok(Audio {
        hash,
        clean_hash: None,
        bytes: input.len(),
        sample_rate: wave.rate,
        channels: wave.channels,
        bits: wave.bits,
        float: wave.float,
        frames: wave.frames,
        duration_ms,
        peak: peak.min(1.0),
        rms: (squares / (wave.frames * usize::from(wave.channels)) as f64)
            .sqrt()
            .min(1.0),
        full_scale,
        silent: end == 0,
        leading_ms: if end == 0 {
            duration_ms
        } else {
            wave.ms(first)
        },
        trailing_ms: if end == 0 {
            duration_ms
        } else {
            wave.ms(wave.frames - end)
        },
        peaks: bins
            .into_iter()
            .map(|value| (value.min(1.0) * 255.0).round() as u8)
            .collect(),
    })
}

pub(super) fn clean(input: &[u8]) -> Result<Vec<u8>> {
    encode(parse(input)?, false)
}

pub(super) fn preview(input: &[u8]) -> Result<Vec<u8>> {
    encode(parse(input)?, true)
}

fn encode(wave: Wave<'_>, preview: bool) -> Result<Vec<u8>> {
    let float = wave.float && !preview;
    let code = if float { FLOAT } else { PCM };
    let mask = if preview { None } else { wave.mask };
    let width = if preview { 16 } else { wave.container };
    let align = wave.channels * (width / 8);
    let size = wave.frames * usize::from(align);
    let fmt_size = if mask.is_some() {
        40_u32
    } else if float {
        18
    } else {
        16
    };
    let mut output = Vec::with_capacity(80 + size);
    output.extend_from_slice(b"RIFF\0\0\0\0WAVEfmt ");
    output.extend_from_slice(&fmt_size.to_le_bytes());
    output.extend_from_slice(&if mask.is_some() { EXTENSIBLE } else { code }.to_le_bytes());
    output.extend_from_slice(&wave.channels.to_le_bytes());
    output.extend_from_slice(&wave.rate.to_le_bytes());
    output.extend_from_slice(&(wave.rate * u32::from(align)).to_le_bytes());
    output.extend_from_slice(&align.to_le_bytes());
    output.extend_from_slice(&width.to_le_bytes());
    if let Some(mask) = mask {
        output.extend_from_slice(&22_u16.to_le_bytes());
        output.extend_from_slice(&wave.bits.to_le_bytes());
        output.extend_from_slice(&mask.to_le_bytes());
        output.extend_from_slice(&u32::from(code).to_le_bytes());
        output.extend_from_slice(&GUID_TAIL);
    } else if float {
        output.extend_from_slice(&0_u16.to_le_bytes());
    }
    if float {
        output.extend_from_slice(b"fact\x04\0\0\0");
        output.extend_from_slice(&(wave.frames as u32).to_le_bytes());
    }
    output.extend_from_slice(b"data");
    output.extend_from_slice(&(size as u32).to_le_bytes());
    if preview {
        for sample in wave.samples() {
            // Saturate finite float headroom for the PCM16 player only.
            let value = (sample?.clamp(-1.0, 1.0) * 32_768.0).round() as i16;
            output.extend_from_slice(&value.to_le_bytes());
        }
    } else {
        if wave.float || wave.bits != wave.container {
            wave.samples().try_for_each(|sample| sample.map(drop))?;
        }
        output.extend_from_slice(wave.data);
        if !size.is_multiple_of(2) {
            output.push(0);
        }
    }
    let riff_size = (output.len() - 8) as u32;
    output[4..8].copy_from_slice(&riff_size.to_le_bytes());
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn riff(chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut bytes = b"RIFF\0\0\0\0WAVE".to_vec();
        for &(name, payload) in chunks {
            bytes.extend_from_slice(name);
            bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            bytes.extend_from_slice(payload);
            if !payload.len().is_multiple_of(2) {
                bytes.push(0);
            }
        }
        let size = (bytes.len() - 8) as u32;
        bytes[4..8].copy_from_slice(&size.to_le_bytes());
        bytes
    }

    fn format(tag: u16, rate: u32, channels: u16, bits: u16) -> Vec<u8> {
        let align = channels * (bits / 8);
        [
            tag.to_le_bytes().as_slice(),
            &channels.to_le_bytes(),
            &rate.to_le_bytes(),
            &(rate * u32::from(align)).to_le_bytes(),
            &align.to_le_bytes(),
            &bits.to_le_bytes(),
        ]
        .concat()
    }

    fn extensible(code: u16, bits: u16) -> Vec<u8> {
        let mut fmt = format(EXTENSIBLE, 192_000, 2, 32);
        fmt.extend_from_slice(&22_u16.to_le_bytes());
        fmt.extend_from_slice(&bits.to_le_bytes());
        fmt.extend_from_slice(&3_u32.to_le_bytes());
        fmt.extend_from_slice(&code.to_le_bytes());
        fmt.extend_from_slice(&[0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113]);
        fmt
    }

    fn wav(fmt: &[u8], samples: &[u8]) -> Vec<u8> {
        riff(&[(b"fmt ", fmt), (b"data", samples)])
    }

    fn reject(data: &[u8]) {
        assert!(analyze(data).is_err());
        assert!(clean(data).is_err());
        assert!(preview(data).is_err());
    }

    #[test]
    fn measures_edges_in_frames_and_levels_across_both_channels() {
        let mut samples = [0_i16; 1600];
        samples[0] = 32; // just below the gate
        samples[321] = -33;
        samples[322] = i16::MIN;
        samples[323] = i16::MAX;
        samples[1118] = 16384;
        let data = samples
            .into_iter()
            .flat_map(i16::to_le_bytes)
            .collect::<Vec<_>>();
        let file = wav(&format(PCM, 8000, 2, 16), &data);
        let mut audio = analyze(&file).unwrap();
        assert_eq!((audio.frames, audio.duration_ms), (800, 100));
        assert_eq!((audio.leading_ms, audio.trailing_ms), (20, 30));
        assert!(!audio.silent);
        assert_eq!((audio.peak, audio.full_scale), (1.0, 2));
        let squares: f64 = samples.iter().map(|&s| f64::from(s).powi(2)).sum();
        assert!((audio.rms - (squares / 1600.0).sqrt() / 32768.0).abs() < 1e-12);
        assert_eq!(audio.peaks.len(), 256);
        assert_eq!((audio.peaks[51], audio.peaks[178]), (255, 128));
        assert_eq!(audio.bytes, file.len());
        assert_eq!(audio.hash.len(), 64);
        assert_eq!(preview(&file).unwrap(), file);
        audio.peaks.clear();
        let json = serde_json::to_value(audio).unwrap();
        assert_eq!(json["sampleRate"], 8000);
        assert!(json.get("peaks").is_none());
        assert!(
            serde_json::from_value::<Audio>(json)
                .unwrap()
                .peaks
                .is_empty()
        );
    }

    #[test]
    fn silent_room_tone_and_sub_ms_clips_have_defined_edges() {
        let fmt = format(PCM, 48_000, 1, 16);
        let audio = analyze(&wav(&fmt, &[0; 960])).unwrap();
        assert!(audio.silent);
        assert_eq!(
            (audio.duration_ms, audio.leading_ms, audio.trailing_ms),
            (10, 10, 10)
        );
        assert_eq!((audio.rms, audio.peak), (0.0, 0.0));
        let audio = analyze(&wav(&fmt, &[1, 0])).unwrap();
        assert!(audio.silent && audio.rms > 0.0);
        assert_eq!(
            (audio.duration_ms, audio.leading_ms, audio.trailing_ms),
            (1, 1, 1)
        );
    }

    #[test]
    fn drops_broadcast_metadata_and_preserves_odd_sized_pcm24() {
        let fmt = format(PCM, 44_100, 1, 24);
        let data = [0, 0, 0x80, 255, 255, 0x7f, 0, 0, 0xc0];
        let input = riff(&[
            (b"bext", &[42; 602]),
            (b"fmt ", &fmt),
            (b"iXML", b"<cue>studio</cue>"),
            (b"JUNK", b"address"),
            (b"data", &data),
            (b"LIST", b"INFOcreator"),
        ]);
        let audio = analyze(&input).unwrap();
        assert_eq!(audio.peaks, [255, 255, 128]);
        assert_eq!((audio.frames, audio.full_scale), (3, 2));
        let cleaned = clean(&input).unwrap();
        assert_eq!(cleaned, wav(&fmt, &data));
        assert_ne!(audio.hash, analyze(&cleaned).unwrap().hash);
        let playable = preview(&input).unwrap();
        assert_eq!(parse(&playable).unwrap().data, [0, 128, 255, 127, 0, 192]);
        reject(&input[..input.len() - 1]);
        let mut missing_pad = cleaned;
        missing_pad.pop();
        missing_pad[4] -= 1;
        reject(&missing_pad);
    }

    #[test]
    fn extensible_precision_and_channel_map_survive_metadata_removal() {
        let fmt = extensible(PCM, 24);
        let data = [0, 0, 0, 128, 0, 255, 255, 127];
        let input = wav(&fmt, &data);
        let audio = analyze(&input).unwrap();
        assert_eq!(
            (audio.bits, audio.sample_rate, audio.full_scale),
            (24, 192_000, 2)
        );
        assert_eq!(clean(&input).unwrap(), input);
        assert_eq!(
            preview(&input).unwrap(),
            wav(&format(PCM, 192_000, 2, 16), &[0, 128, 255, 127])
        );
        let mut padded = data;
        padded[4] = 1;
        reject(&wav(&fmt, &padded));
        for (index, replacement) in [(16, 21), (18, 33), (20, 1), (24, 7), (26, 1), (38, 0)] {
            let mut invalid = fmt.clone();
            invalid[index] = replacement;
            reject(&wav(&invalid, &data));
        }
        let pcm32 = wav(
            &format(PCM, 48000, 1, 32),
            &[255, 255, 255, 127, 0, 0, 0, 192],
        );
        let audio = analyze(&pcm32).unwrap();
        assert_eq!(audio.full_scale, 1);
        assert_eq!(audio.peaks, [255, 128]);
    }

    #[test]
    fn float_headroom_is_preserved_in_clean_and_saturated_in_preview() {
        let samples = [-1.25_f32, 1.0, -0.5, 0.25];
        let data = samples
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect::<Vec<_>>();
        for fmt in [format(FLOAT, 48000, 2, 32), extensible(FLOAT, 32)] {
            let input = wav(&fmt, &data);
            let audio = analyze(&input).unwrap();
            assert!(audio.float);
            assert_eq!((audio.peak, audio.full_scale), (1.0, 2));
            assert_eq!(audio.peaks, [255, 128]);
            assert_eq!(audio.rms, (2.875_f64 / 4.0).sqrt());
            let cleaned = clean(&input).unwrap();
            assert_eq!(parse(&cleaned).unwrap().data, data);
            assert_eq!(clean(&cleaned).unwrap(), cleaned);
            let playable = preview(&input).unwrap();
            assert_eq!(
                parse(&playable).unwrap().data,
                [0, 128, 255, 127, 0, 192, 0, 32]
            );
            for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
                let mut invalid = data.clone();
                invalid[12..].copy_from_slice(&bad.to_le_bytes());
                reject(&wav(&fmt, &invalid));
            }
        }
    }

    #[test]
    fn rejects_conflicting_chunks_and_inconsistent_headers() {
        let fmt = format(PCM, 48000, 1, 16);
        let data = [1, 2];
        reject(&riff(&[(b"fmt ", &fmt), (b"fmt ", &fmt), (b"data", &data)]));
        reject(&riff(&[(b"data", &data), (b"fmt ", &fmt)]));
        reject(&riff(&[
            (b"fmt ", &fmt),
            (b"data", &data),
            (b"data", &data),
        ]));
        reject(&riff(&[
            (b"fmt ", &fmt),
            (b"fact", &[0; 4]),
            (b"data", &data),
        ]));
        reject(&riff(&[
            (b"fmt ", &fmt),
            (b"LIST", b"wavl"),
            (b"data", &data),
        ]));
        reject(&wav(&fmt, &[]));
        reject(&wav(&fmt, &[0]));
        reject(&wav(&format(PCM, 48000, 2, 16), &data));
        reject(&wav(&format(PCM, 7999, 1, 16), &data));
        reject(&wav(&format(PCM, 192001, 1, 16), &data));
        reject(&wav(&format(PCM, 48000, 3, 16), &[0; 6]));
        reject(&wav(&format(PCM, 48000, 1, 8), &data));
        reject(&wav(&format(7, 48000, 1, 16), &data));
        reject(&wav(&format(FLOAT, 48000, 1, 16), &data));
        for offset in [0, 4, 8, 12, 16, 28, 32, 40] {
            let mut invalid = wav(&fmt, &data);
            invalid[offset..offset + 4].fill(255);
            reject(&invalid);
        }
    }

    #[test]
    fn caps_input_and_bounds_the_largest_float_header_expansion() {
        let bytes = wav(&format(FLOAT, 48000, 1, 32), &vec![0; MAX_WAVE - 44]);
        assert_eq!(bytes.len(), MAX_WAVE);
        assert_eq!(clean(&bytes).unwrap().len(), MAX_WAVE + 14);
        assert_eq!(preview(&bytes).unwrap().len(), 44 + (MAX_WAVE - 44) / 2);
        reject(&wav(&format(FLOAT, 48000, 1, 32), &vec![0; MAX_WAVE - 40]));
    }

    #[test]
    fn malformed_short_inputs_and_chunk_mutations_are_bounded() {
        let seed = wav(&extensible(FLOAT, 32), &[0; 16]);
        for n in 0..seed.len() {
            reject(&seed[..n]);
        }
        let mut state = 0x1935_2a73_u32;
        let mut byte = || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 24) as u8
        };
        for i in 0..4096 {
            let mut data = match i % 3 {
                0 => (0..byte()).map(|_| byte()).collect::<Vec<_>>(),
                1 => riff(&[
                    (b"fmt ", &seed[..usize::from(byte()) % seed.len()]),
                    (b"data", &[0; 4]),
                ]),
                _ => seed.clone(),
            };
            if !data.is_empty() {
                let index = usize::from(byte()) % data.len();
                data[index] ^= byte();
            }
            if let Ok(audio) = analyze(&data) {
                let clean = clean(&data).unwrap();
                let preview = preview(&data).unwrap();
                assert_eq!(analyze(&clean).unwrap().frames, audio.frames);
                assert_eq!(analyze(&preview).unwrap().frames, audio.frames);
                assert!(clean.len() <= data.len() + 14 && preview.len() <= data.len());
            } else {
                reject(&data);
            }
        }
    }
}
