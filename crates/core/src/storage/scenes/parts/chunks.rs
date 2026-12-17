//! Content-defined pages let a variable-length edit reuse the following
//! bytes even when their absolute offsets move. The rolling Gear hash only
//! chooses cuts. SHA-256 still authenticates every page and the ordered root.
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

pub(super) const MIN: usize = 8 * 1024;
pub(super) const MAX: usize = 64 * 1024;
const MASK: u64 = (1 << 14) - 1;
static GEAR: LazyLock<[u64; 256]> = LazyLock::new(|| {
    std::array::from_fn(|i| {
        let digest = Sha256::digest([i as u8]);
        u64::from_le_bytes(digest[..8].try_into().unwrap())
    })
});

pub(super) fn split(mut bytes: &[u8]) -> impl Iterator<Item = &[u8]> {
    let table = &*GEAR;
    std::iter::from_fn(move || {
        if bytes.is_empty() {
            return None;
        }
        let mut end = bytes.len().min(MAX);
        if end > MIN {
            // Each shift discards one bit. Earlier bytes have no effect
            // on the first eligible cut after the 64-byte window.
            let mut hash = 0u64;
            let start = MIN - u64::BITS as usize;
            for (i, &byte) in bytes[start..end].iter().enumerate() {
                hash = (hash << 1).wrapping_add(table[byte as usize]);
                let size = start + i + 1;
                if size >= MIN && hash & MASK == 0 {
                    end = size;
                    break;
                }
            }
        }
        let (part, rest) = bytes.split_at(end);
        bytes = rest;
        Some(part)
    })
}
