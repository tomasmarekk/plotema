//! Literal argument identity matters, including the number of occurrences.
//! Unnumbered printf arguments also depend on call-site order.
use regex::Regex;
use std::{collections::BTreeMap, sync::LazyLock};

static TOKENS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?x)
        %% |
        \{\{[ \t]*[\w.:-]+[ \t]*\}\} |
        \$?\{[\w.:-]+\} |
        \$[0-9]+ |
        %[A-Za-z_][A-Za-z0-9_]+% |
        %(?:[0-9]+\$)?[-+\x23'0]*(?:[0-9]+|\*)?(?:\.(?:[0-9]+|\*))?
          (?:hh|ll|[hljztL])?[diuoxXfFeEgGaAcspn]
    ",
    )
    .unwrap()
});

pub(super) fn compare<'a>(
    source: &'a str,
    translated: &'a str,
    budget: &mut usize,
    mut mismatch: impl FnMut(&'static str, &'a str, i32),
) -> Option<bool> {
    let mut counts = BTreeMap::new();
    let mut source_order = Vec::new();
    let mut target_order = Vec::new();
    for (text, delta, order) in [
        (source, 1, &mut source_order),
        (translated, -1, &mut target_order),
    ] {
        for token in TOKENS.find_iter(text).map(|m| m.as_str()) {
            *budget = budget.checked_sub(1)?;
            if token == "%%" || token.len() > 128 {
                continue;
            }
            *counts.entry(token).or_insert(0_i32) += delta;
            if token.starts_with('%') && !token.ends_with('%') && !token.contains('$') {
                order.push(token);
            }
        }
    }
    let mut same = true;
    for (token, amount) in counts {
        if amount > 0 {
            same = false;
            mismatch("missingPlaceholder", token, amount);
        } else if amount < 0 {
            same = false;
            mismatch("extraPlaceholder", token, -amount);
        }
    }
    Some(same && source_order != target_order)
}
