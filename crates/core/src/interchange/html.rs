//! Size-limited writer and escaping for self-contained, printable documents.
use super::MAX_EXPORT;
use std::fmt::{self, Write};

// Stop even during expansion of a single escaped field or repeated group name.
pub(crate) struct Document(pub(crate) String);
impl Write for Document {
    fn write_str(&mut self, value: &str) -> fmt::Result {
        if value.len() > MAX_EXPORT - self.0.len() {
            return Err(fmt::Error);
        }
        self.0.push_str(value);
        Ok(())
    }
}

pub(crate) struct Text<'a>(pub(crate) &'a str);
impl fmt::Display for Text<'_> {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut start = 0;
        for (i, c) in self.0.char_indices() {
            let entity = match c {
                '&' => "&amp;",
                '<' => "&lt;",
                '>' => "&gt;",
                '"' => "&quot;",
                '\'' => "&#39;",
                _ => continue,
            };
            out.write_str(&self.0[start..i])?;
            out.write_str(entity)?;
            start = i + 1;
        }
        out.write_str(&self.0[start..])
    }
}
