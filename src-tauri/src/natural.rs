//! Ordering names the way a person reads them.
//!
//! The scan reports what it found as it goes, and the table in the window
//! sorts the same names with `Intl.Collator`'s numeric mode — which reads each
//! run of digits as the number it is, so `S01E10` lands after `S01E09` rather
//! than next to `S01E01`. Sorting here bytewise meant the progress a scan
//! reads out was in a different order from the list it produced.
//!
//! This is not a reimplementation of a locale-aware collator, and it does not
//! need to be: it has to agree with that one about the thing anybody would
//! notice, which is the numbers. Letters are compared with case folded away,
//! because bytewise puts every capital ahead of every lower-case letter and
//! `Z.mkv` before `a.mkv` is the other half of the same complaint.
//!
//! The comparison is a total order — two names that fold to the same thing
//! fall back to comparing the originals byte for byte — so sorting stays
//! stable and `dedup` still finds its duplicates next to each other.

use std::cmp::Ordering;

/// Compare two names the way the window's list does.
pub fn compare(a: &str, b: &str) -> Ordering {
    let left: Vec<char> = a.chars().collect();
    let right: Vec<char> = b.chars().collect();
    let (mut i, mut j) = (0usize, 0usize);

    while i < left.len() && j < right.len() {
        if left[i].is_ascii_digit() && right[j].is_ascii_digit() {
            let (run_left, next_i) = digits(&left, i);
            let (run_right, next_j) = digits(&right, j);
            match by_value(run_left, run_right) {
                Ordering::Equal => {}
                other => return other,
            }
            i = next_i;
            j = next_j;
        } else {
            match left[i].to_ascii_lowercase().cmp(&right[j].to_ascii_lowercase()) {
                Ordering::Equal => {}
                other => return other,
            }
            i += 1;
            j += 1;
        }
    }

    // One ran out: the shorter name comes first. If neither did, the two are
    // the same but for case or leading zeros, and the bytes decide so that
    // the order is total rather than arbitrary.
    (left.len() - i).cmp(&(right.len() - j)).then_with(|| a.cmp(b))
}

/// The run of digits starting at `from`, and where it ends.
fn digits(text: &[char], from: usize) -> (&[char], usize) {
    let mut end = from;
    while end < text.len() && text[end].is_ascii_digit() {
        end += 1;
    }
    (&text[from..end], end)
}

/// Two runs of digits, as numbers. Longer wins once the padding is gone, and
/// the digits themselves settle runs of the same length — so this holds for
/// numbers far past anything an integer would take.
fn by_value(a: &[char], b: &[char]) -> Ordering {
    let left = without_padding(a);
    let right = without_padding(b);
    left.len().cmp(&right.len()).then_with(|| left.cmp(right))
}

fn without_padding(run: &[char]) -> &[char] {
    let first = run.iter().position(|c| *c != '0').unwrap_or(run.len());
    // All zeros is the number nought, not an empty string.
    if first == run.len() {
        &run[run.len() - 1..]
    } else {
        &run[first..]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sorted(mut names: Vec<&str>) -> Vec<&str> {
        names.sort_by(|a, b| compare(a, b));
        names
    }

    #[test]
    fn episode_ten_follows_episode_nine() {
        assert_eq!(
            sorted(vec!["Show - S01E10.mkv", "Show - S01E02.mkv", "Show - S01E09.mkv"]),
            vec!["Show - S01E02.mkv", "Show - S01E09.mkv", "Show - S01E10.mkv"]
        );
    }

    #[test]
    fn reads_a_number_anywhere_in_the_path() {
        assert_eq!(
            sorted(vec!["TV/Season 10/a.mkv", "TV/Season 2/a.mkv", "TV/Season 9/a.mkv"]),
            vec!["TV/Season 2/a.mkv", "TV/Season 9/a.mkv", "TV/Season 10/a.mkv"]
        );
    }

    #[test]
    fn reads_both_numbers_in_a_name() {
        assert_eq!(
            sorted(vec!["S10E2", "S2E10", "S10E10", "S2E2"]),
            vec!["S2E2", "S2E10", "S10E2", "S10E10"]
        );
    }

    #[test]
    fn padding_does_not_change_the_number() {
        assert_eq!(compare("e007", "e8"), Ordering::Less);
        assert_eq!(compare("e8", "e007"), Ordering::Greater);
        // The window's collator calls two spellings of the same number equal.
        // Here they cannot be: two names that are not the same name have to
        // sort to two different places, or `dedup` would be deciding which
        // spelling to keep. They land next to each other, which is the part
        // anybody reading the list sees.
        assert_eq!(sorted(vec!["e10", "e09", "e9", "e8"]), vec!["e8", "e09", "e9", "e10"]);
    }

    #[test]
    fn capitals_do_not_jump_the_queue() {
        assert_eq!(sorted(vec!["Zulu.mkv", "alpha.mkv"]), vec!["alpha.mkv", "Zulu.mkv"]);
    }

    #[test]
    fn ordinary_names_are_left_alone() {
        assert_eq!(
            sorted(vec!["Heat.mkv", "Casablanca.mkv", "Alien.mkv"]),
            vec!["Alien.mkv", "Casablanca.mkv", "Heat.mkv"]
        );
    }

    #[test]
    fn the_same_name_is_the_same_name() {
        assert_eq!(compare("Alien.mkv", "Alien.mkv"), Ordering::Equal);
    }

    #[test]
    fn it_answers_the_same_both_ways_round() {
        let names = ["a1", "a10", "a2", "A2", "b", "a10b", "a010"];
        for left in names {
            for right in names {
                assert_eq!(
                    compare(left, right),
                    compare(right, left).reverse(),
                    "{left} against {right}"
                );
            }
        }
    }

    #[test]
    fn a_number_too_big_for_an_integer_still_counts() {
        assert_eq!(
            compare("f99999999999999999999998", "f99999999999999999999999"),
            Ordering::Less
        );
    }
}
