//! Story dates are proleptic Gregorian days, independent of system time
//! zones, clock changes, and the date on which a script is opened.
#[derive(Clone, Copy)]
pub(super) struct Date(i64);

fn before_year(year: i64) -> i64 {
    let y = year - 1;
    365 * y + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400)
}

fn month_length(year: i64, month: i64) -> i64 {
    match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    }
}

impl Date {
    pub fn parse(value: &str) -> Option<Self> {
        if value.len() != 10
            || !value.bytes().enumerate().all(|(i, b)| match i {
                4 | 7 => b == b'-',
                _ => b.is_ascii_digit(),
            })
        {
            return None;
        }
        let year = value[..4].parse().ok()?;
        let month = value[5..7].parse().ok()?;
        let day = value[8..].parse().ok()?;
        if year < 1 || !(1..=month_length(year, month)).contains(&day) {
            return None;
        }
        let prior = (1..month).map(|m| month_length(year, m)).sum::<i64>();
        Some(Self(before_year(year) + prior + day - 1))
    }

    // Day zero is Monday, 0001-01-01.
    pub fn weekday(self) -> i64 {
        self.0.rem_euclid(7)
    }

    pub fn offset(self, days: i64) -> String {
        let serial = self.0 + days;
        // Bound the search even for offsets millions of days before Day 1.
        let span = serial.abs() / 365 + 2;
        let (mut year, mut upper) = (-span, span);
        while upper - year > 1 {
            let mid = year + (upper - year) / 2;
            if before_year(mid) <= serial {
                year = mid;
            } else {
                upper = mid;
            }
        }
        let mut day = serial - before_year(year) + 1;
        let mut month = 1;
        while day > month_length(year, month) {
            day -= month_length(year, month);
            month += 1;
        }
        if (1..=9999).contains(&year) {
            format!("{year:04}-{month:02}-{day:02}")
        } else {
            format!("{year:+07}-{month:02}-{day:02}")
        }
    }
}
