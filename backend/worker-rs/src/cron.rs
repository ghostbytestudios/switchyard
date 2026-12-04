use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Datelike, Duration, Timelike, Utc};
use chrono_tz::Tz;

pub struct CronSpec {
    minutes: Vec<bool>,
    hours: Vec<bool>,
    doms: Vec<bool>,
    months: Vec<bool>,
    dows: Vec<bool>,
    dom_restricted: bool,
    dow_restricted: bool,
}

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];
const DAYS: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

impl CronSpec {
    pub fn parse(expr: &str) -> Result<CronSpec> {
        let fields: Vec<&str> = expr.split_whitespace().collect();
        if fields.len() != 5 {
            bail!("a cron expression needs five fields");
        }
        let minutes = parse_field(fields[0], 0, 59, &[])?;
        let hours = parse_field(fields[1], 0, 23, &[])?;
        let doms = parse_field(fields[2], 1, 31, &[])?;
        let months = parse_field(fields[3], 1, 12, &MONTHS)?;
        let dows = parse_dow(fields[4])?;
        Ok(CronSpec {
            minutes,
            hours,
            doms,
            months,
            dows,
            dom_restricted: fields[2] != "*",
            dow_restricted: fields[4] != "*",
        })
    }

    fn matches(&self, local: &DateTime<Tz>) -> bool {
        let minute = local.minute() as usize;
        let hour = local.hour() as usize;
        let month = local.month() as usize;
        let dom = local.day() as usize;
        let dow = local.weekday().num_days_from_sunday() as usize;
        if !self.minutes[minute] || !self.hours[hour] || !self.months[month - 1] {
            return false;
        }
        let dom_match = self.doms[dom - 1];
        let dow_match = self.dows[dow];
        if self.dom_restricted && self.dow_restricted {
            dom_match || dow_match
        } else if self.dom_restricted {
            dom_match
        } else if self.dow_restricted {
            dow_match
        } else {
            true
        }
    }

    pub fn next_after(&self, after: DateTime<Utc>, tz: Tz) -> Option<DateTime<Utc>> {
        let start = (after + Duration::minutes(1))
            .with_second(0)
            .and_then(|t| t.with_nanosecond(0))
            .unwrap_or(after);
        let mut candidate = start;
        for _ in 0..(366 * 24 * 60) {
            let local = candidate.with_timezone(&tz);
            if self.matches(&local) {
                return Some(candidate);
            }
            candidate += Duration::minutes(1);
        }
        None
    }
}

fn parse_dow(field: &str) -> Result<Vec<bool>> {
    let mut set = parse_field(field, 0, 7, &DAYS)?;
    if set.len() == 8 {
        if set[7] {
            set[0] = true;
        }
        set.truncate(7);
    }
    Ok(set)
}

fn parse_field(field: &str, min: u32, max: u32, names: &[&str]) -> Result<Vec<bool>> {
    let size = (max - min + 1) as usize;
    let mut set = vec![false; size];
    for part in field.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((range, step)) => (
                range,
                step.parse::<u32>()
                    .map_err(|_| anyhow!("bad step in \"{field}\""))?,
            ),
            None => (part, 1),
        };
        if step == 0 {
            bail!("step of zero in \"{field}\"");
        }
        let (lo, hi) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            (value_of(a, min, max, names)?, value_of(b, min, max, names)?)
        } else {
            let v = value_of(range, min, max, names)?;
            if part.contains('/') {
                (v, max)
            } else {
                (v, v)
            }
        };
        if lo > hi {
            bail!("range \"{range}\" is reversed");
        }
        let mut v = lo;
        while v <= hi {
            set[(v - min) as usize] = true;
            v += step;
        }
    }
    Ok(set)
}

fn value_of(token: &str, min: u32, max: u32, names: &[&str]) -> Result<u32> {
    let token = token.trim();
    if let Ok(n) = token.parse::<u32>() {
        if n < min || n > max {
            bail!("value {n} is out of range");
        }
        return Ok(n);
    }
    let lower = token.to_lowercase();
    if let Some(idx) = names.iter().position(|n| *n == lower) {
        return Ok(min + idx as u32);
    }
    bail!("\"{token}\" is not a valid cron value")
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn at(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, m, d, h, min, 0).unwrap()
    }

    #[test]
    fn weekdays_match_unix_monday_to_friday() {
        let spec = CronSpec::parse("0 9 * * 1-5").unwrap();
        let mut next = at(2026, 12, 4, 10, 0);
        let mut days = Vec::new();
        for _ in 0..5 {
            next = spec.next_after(next, chrono_tz::UTC).unwrap();
            days.push(next.weekday().num_days_from_monday());
        }
        assert_eq!(days, vec![0, 1, 2, 3, 4]);
        assert_eq!(next.hour(), 9);
    }

    #[test]
    fn sunday_is_zero_and_seven() {
        let zero = CronSpec::parse("0 0 * * 0").unwrap();
        let seven = CronSpec::parse("0 0 * * 7").unwrap();
        let start = at(2026, 12, 4, 0, 0);
        let a = zero.next_after(start, chrono_tz::UTC).unwrap();
        let b = seven.next_after(start, chrono_tz::UTC).unwrap();
        assert_eq!(a, b);
        assert_eq!(a.weekday(), chrono::Weekday::Sun);
    }

    #[test]
    fn step_every_five_minutes() {
        let spec = CronSpec::parse("*/5 * * * *").unwrap();
        let next = spec
            .next_after(at(2026, 12, 4, 10, 2), chrono_tz::UTC)
            .unwrap();
        assert_eq!(next.minute(), 5);
    }

    #[test]
    fn honours_timezone() {
        let spec = CronSpec::parse("0 9 * * *").unwrap();
        let tz: Tz = "America/New_York".parse().unwrap();
        let next = spec.next_after(at(2026, 12, 4, 0, 0), tz).unwrap();
        assert_eq!(next.with_timezone(&tz).hour(), 9);
    }

    #[test]
    fn rejects_bad_expressions() {
        assert!(CronSpec::parse("not a cron").is_err());
        assert!(CronSpec::parse("* * * *").is_err());
        assert!(CronSpec::parse("60 * * * *").is_err());
    }
}
