//! Resolving the ffmpeg toolchain and this machine's encoder capabilities.
//!
//! Every answer here is proved by running something rather than by reading a
//! list. A build advertises `h264_nvenc` on a machine with no NVIDIA driver,
//! and advertises `libplacebo` on one with no Vulkan device; both fail at open
//! time, which without this would surface as a mystifying failure partway
//! through someone's first real repair.

use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tauri::AppHandle;
use tokio::process::Command;

use crate::locate::{locate, locate_dovi_tool, locate_mp4tags, locate_qt_faststart, node_platform};

/// Hardware encoders worth asking about, in the order they are reported.
const HARDWARE_ENCODERS: &[&str] = &[
    "h264_nvenc",
    "hevc_nvenc",
    "h264_qsv",
    "hevc_qsv",
    "h264_amf",
    "hevc_amf",
    "h264_videotoolbox",
    "hevc_videotoolbox",
    "h264_vaapi",
    "hevc_vaapi",
];

/// Long enough for a cold GPU driver to wake up, short enough that a hung
/// probe does not hold the window on a spinner.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

/// The name the Vulkan device is created under, and the name the filter graph
/// asks for.
///
/// One constant because they are one thing. ffmpeg refuses the whole run when
/// they differ — "Invalid filter device", before it has even opened the input
/// — so a probe with two spellings reports "no libplacebo" on every machine,
/// whatever the build and the GPU can actually do. That is not hypothetical:
/// the 0.4.0 rename rewrote the old product name in both lines and hyphenated
/// the second of them, and for a month this said no to everyone.
const VULKAN_DEVICE: &str = "videofilefixer";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub platform: String,
    pub available: Vec<String>,
    pub nvenc: bool,
    pub videotoolbox: bool,
    pub qsv: bool,
    pub amf: bool,
    pub libplacebo: bool,
    /// What the probe printed when libplacebo could not run.
    ///
    /// Swallowing it is how the device-name typo survived a month: the screen
    /// said "this ffmpeg has no working libplacebo", which was a true
    /// statement about a probe that could never have succeeded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub libplacebo_why: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffmpeg_version: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffmpeg_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffprobe_path: Option<String>,
    /// Moves an MP4's index in one pass; optional, ffmpeg does it otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub qt_faststart_path: Option<String>,
    /// Writes a file's own tags without rewriting it; optional.
    pub mp4tags_path: Option<String>,
    /// Converts a Dolby Vision profile 7 stream to 8.1; optional.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dovi_tool_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffmpeg_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffprobe_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ffmpeg_version: Option<String>,
    pub ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<Capabilities>,
}

/// Run a command, returning its combined output, or `None` if it failed, could
/// not start, or took too long.
///
/// Most probes only want the yes or no. `run_reporting` is for the one that
/// has to be able to say why, and this is written in terms of it.
async fn run(binary: &str, args: &[&str]) -> Option<String> {
    run_reporting(binary, args).await.ok()
}

/// Run a command, keeping what a failure printed.
///
/// The `Err` side is for a person to read: what the program wrote to its error
/// output, or why it could not be started or had to be abandoned.
async fn run_reporting(binary: &str, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new(binary);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // The timeout below abandons the wait; this is what makes it abandon
        // the process too. A GPU driver that hangs on a test encode would
        // otherwise leave an ffmpeg running for every probe.
        .kill_on_drop(true);

    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: a probe must not flash a console window.
        command.creation_flags(0x0800_0000);
    }

    let output = match tokio::time::timeout(PROBE_TIMEOUT, command.output()).await {
        Err(_) => return Err(format!("it was still running after {}s", PROBE_TIMEOUT.as_secs())),
        Ok(Err(why)) => return Err(format!("it could not be started: {why}")),
        Ok(Ok(output)) => output,
    };
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    if !output.status.success() {
        // What it printed, not the exit code: the code is the same number for
        // every way this can go wrong, and the text is the whole answer.
        let said = text.trim();
        return Err(if said.is_empty() {
            format!("it exited {} and printed nothing", output.status)
        } else {
            said.to_string()
        });
    }
    Ok(text)
}

/// The first line of the version banner, which also proves the binary runs.
async fn version_of(binary: &str) -> Option<String> {
    let output = run(binary, &["-version"]).await?;
    output.lines().next().map(|line| line.trim().to_string())
}

/// Encode a few frames to confirm an encoder actually opens on this machine.
async fn encoder_works(ffmpeg: &str, encoder: &str) -> bool {
    run(
        ffmpeg,
        &[
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x240:rate=25:duration=0.2",
            "-c:v",
            encoder,
            "-frames:v",
            "3",
            "-f",
            "null",
            "-",
        ],
    )
    .await
    .is_some()
}

/// Run a frame through the real Dolby Vision filter chain.
///
/// The chain is passed in rather than written here: it lives in
/// `@shared/plex/rules`, next to the code that builds the repair command, so
/// that the thing being proved and the thing being run cannot drift apart. A
/// build can have libplacebo and still refuse an option this chain needs, and
/// finding that out during a repair costs an hour of encoding and a file whose
/// colours are wrong.
async fn libplacebo_works(ffmpeg: &str, filter: &str) -> Result<(), String> {
    let args = libplacebo_probe_args(filter);
    let borrowed: Vec<&str> = args.iter().map(String::as_str).collect();
    run_reporting(ffmpeg, &borrowed).await.map(|_| ())
}

/// The probe's arguments, built rather than written out.
///
/// Separate from running them so the one thing that has silently broken here
/// — the two spellings of the device name drifting apart — can be asserted
/// without an ffmpeg to run.
fn libplacebo_probe_args(filter: &str) -> Vec<String> {
    vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-init_hw_device".to_string(),
        format!("vulkan={VULKAN_DEVICE}"),
        "-filter_hw_device".to_string(),
        VULKAN_DEVICE.to_string(),
        "-f".to_string(),
        "lavfi".to_string(),
        "-i".to_string(),
        "testsrc=size=320x240:rate=25:duration=0.2".to_string(),
        "-vf".to_string(),
        filter.to_string(),
        "-frames:v".to_string(),
        "2".to_string(),
        "-f".to_string(),
        "null".to_string(),
        "-".to_string(),
    ]
}

async fn detect(ffmpeg: &str, dolby_vision_filter: &str) -> Capabilities {
    let listed = run(ffmpeg, &["-hide_banner", "-encoders"])
        .await
        .unwrap_or_default();
    let available: Vec<String> = HARDWARE_ENCODERS
        .iter()
        .filter(|name| listed.contains(**name))
        .map(|name| (*name).to_string())
        .collect();

    let has = |suffix: &str| available.iter().any(|name| name.ends_with(suffix));

    let nvenc = has("_nvenc") && encoder_works(ffmpeg, "h264_nvenc").await;
    let videotoolbox = has("_videotoolbox") && encoder_works(ffmpeg, "h264_videotoolbox").await;
    let qsv = has("_qsv") && encoder_works(ffmpeg, "h264_qsv").await;
    let amf = has("_amf") && encoder_works(ffmpeg, "h264_amf").await;
    let placebo = libplacebo_works(ffmpeg, dolby_vision_filter).await;

    Capabilities {
        platform: node_platform().to_string(),
        available,
        nvenc,
        videotoolbox,
        qsv,
        amf,
        libplacebo: placebo.is_ok(),
        libplacebo_why: placebo.err(),
        ffmpeg_version: version_of(ffmpeg).await,
    }
}

pub async fn resolve(
    app: &AppHandle,
    ffmpeg_override: Option<&str>,
    ffprobe_override: Option<&str>,
    dolby_vision_filter: &str,
) -> Environment {
    let ffmpeg = locate(app, "ffmpeg", ffmpeg_override);
    let ffprobe = locate(app, "ffprobe", ffprobe_override);

    let (Some(ffmpeg), Some(ffprobe)) = (ffmpeg, ffprobe) else {
        let missing = match (
            locate(app, "ffmpeg", ffmpeg_override).is_none(),
            locate(app, "ffprobe", ffprobe_override).is_none(),
        ) {
            (true, true) => "ffmpeg and ffprobe",
            (true, false) => "ffmpeg",
            _ => "ffprobe",
        };
        return Environment {
            ready: false,
            problem: Some(format!(
                "Could not find {missing}. Install FFmpeg and point Settings → FFmpeg at it, or run \
                 \"npm run fetch:ffmpeg\" in the project to download the bundled binaries."
            )),
            ..Environment::default()
        };
    };

    let ffmpeg_path = ffmpeg.path.to_string_lossy().into_owned();
    let ffprobe_path = ffprobe.path.to_string_lossy().into_owned();

    let Some(version) = version_of(&ffmpeg_path).await else {
        return Environment {
            ready: false,
            problem: Some(format!(
                "Found ffmpeg at {ffmpeg_path} but it would not run. Check that the file is executable."
            )),
            ffmpeg_path: Some(ffmpeg_path),
            ffprobe_path: Some(ffprobe_path),
            ..Environment::default()
        };
    };

    let capabilities = detect(&ffmpeg_path, dolby_vision_filter).await;

    // One line per probe — it is cached, so this is not chatty — naming what
    // was found and where. "It says ffmpeg is missing" is a very different
    // question from "it found the wrong ffmpeg", and without this there is
    // nothing in a log to tell them apart.
    eprintln!(
        "videofilefixer: ffmpeg {} ({}), encoders [{}]{}",
        ffmpeg_path,
        ffmpeg.source,
        capabilities.available.join(", "),
        // Why, not just whether. A log that says the filter is missing on
        // every machine is a log that says nothing; the reason is what makes
        // a run on somebody else's computer worth reading.
        match (&capabilities.libplacebo, &capabilities.libplacebo_why) {
            (true, _) => ", libplacebo".to_string(),
            (false, Some(why)) => format!(", no libplacebo: {}", why.replace('\n', " ")),
            (false, None) => ", no libplacebo".to_string(),
        }
    );

    let qt_faststart_path =
        locate_qt_faststart(app, &ffmpeg.path).map(|path| path.to_string_lossy().into_owned());
    let mp4tags_path =
        locate_mp4tags(app, Some(&ffmpeg.path)).map(|path| path.to_string_lossy().into_owned());
    let dovi_tool_path =
        locate_dovi_tool(app, Some(&ffmpeg.path)).map(|path| path.to_string_lossy().into_owned());

    Environment {
        ffmpeg_path: Some(ffmpeg_path),
        ffprobe_path: Some(ffprobe_path),
        qt_faststart_path,
        mp4tags_path,
        dovi_tool_path,
        ffmpeg_source: Some(ffmpeg.source.to_string()),
        ffprobe_source: Some(ffprobe.source.to_string()),
        ffmpeg_version: Some(version),
        ready: true,
        problem: None,
        hint: None,
        capabilities: Some(capabilities),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The two halves of the device name, which ffmpeg requires to agree.
    ///
    /// This is the assertion that was missing. The 0.4.0 rename hyphenated one
    /// of them and nothing noticed, because the only symptom was the probe
    /// answering "no" — which is also what it answers on a machine with no
    /// Vulkan driver, and that is a real and common answer.
    #[test]
    fn the_device_is_created_under_the_name_the_filter_asks_for() {
        let args = libplacebo_probe_args("libplacebo=apply_dolbyvision=true");
        let after = |flag: &str| -> String {
            let at = args
                .iter()
                .position(|arg| arg == flag)
                .expect("the flag is in the probe");
            args[at + 1].clone()
        };
        assert_eq!(after("-init_hw_device"), format!("vulkan={VULKAN_DEVICE}"));
        assert_eq!(after("-filter_hw_device"), VULKAN_DEVICE);
    }

    /// The chain being proved is the chain that will run, passed in from the
    /// one place it is written down.
    #[test]
    fn the_filter_it_is_given_is_the_filter_it_runs() {
        let args = libplacebo_probe_args("libplacebo=whatever:format=yuv420p10le");
        let at = args.iter().position(|arg| arg == "-vf").expect("a filter flag");
        assert_eq!(args[at + 1], "libplacebo=whatever:format=yuv420p10le");
    }
}
