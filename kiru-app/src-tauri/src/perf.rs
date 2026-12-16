// KIRU round 4 Part B — VANTAGE performance mission, phases 2-7.
//
// Everything in this module is additive: the editor, the export graph and
// the project format are unchanged. It owns:
//   Phase 2 — bounded caches (probe cache + LRU frame cache), settings
//   Phase 3 — hardware-accel detection (software fallback), overlay
//             720p pre-scale, `-threads` matching the CPU share
//   Phase 4 — lazy thumbnails / fast startup support (commands used by
//             the frontend; the parallel load lives in lib.rs)
//   Phase 5 — AI resource manager: lazy load-on-use, session reuse
//             (refcounted models), concurrency + memory budget,
//             cancelable sidecar jobs, release after use. This is the
//             COORDINATION surface for the Part A sidecar (faster-whisper
//             / rembg / CorridorKey): Part A spawns its sidecar processes
//             through `ai_start_job`, it does NOT duplicate this manager.
//             No ONNX Runtime is embedded in the Rust core — inference
//             runs in the Python sidecar (Part A), which uses ONNX
//             Runtime int8; this module enforces the budgets around it.
//   Phase 6 — editing proxies (background, deduped, preview-only, with
//             an export guard so a proxy can never be exported)
//   Phase 7 — adaptive engine support: perf_stats + release_caches
//             (the policy lives in the frontend RAF tick).
//
// Cache locations: everything under the app data dir
// (~/.local/share/com.kiru.app/): perf-settings.json, probe-cache.json,
// overlay-720p/, proxies/, progress/. Never /tmp (512 MB tmpfs here).
use super::*;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

// ------------------------------------------------------------ settings

/// Round 4 Part B performance settings, persisted to
/// `<app-data>/perf-settings.json`. All fields have safe defaults and
/// are clamped on load, so a hand-edited or older file can never set
/// a 0-byte cache or 64 export threads.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PerfSettings {
    /// Frame-cache byte budget (MiB). Default 64.
    #[serde(default = "default_cache_mb")]
    pub cache_max_mb: u64,
    /// Frame-cache entry budget (frames). Default 128.
    #[serde(default = "default_cache_frames")]
    pub cache_max_frames: usize,
    /// Editing-proxy quality: "off" | "480p" | "720p". Default "480p"
    /// (fix2 round 4: proxies on by default for preview).
    /// (behaviour unchanged until the user opts in).
    #[serde(default = "default_proxy_quality")]
    pub proxy_quality: String,
    /// Adaptive preview degradation (Phase 7). Default true.
    #[serde(default = "default_true")]
    pub adaptive_enabled: bool,
    /// ffmpeg `-threads` for export. Default 2: the audit found the
    /// cell's 1.5-CPU share is the binding constraint and ffmpeg's
    /// default (visible cores = 4) oversubscribes it.
    #[serde(default = "default_export_threads")]
    pub export_threads: u32,
    /// Hardware encoder: "auto" | "software" | "vaapi" | "nvenc".
    /// Default "auto" — uses a detected encoder, else libx264.
    #[serde(default = "default_hwaccel")]
    pub hwaccel: String,
    /// Max concurrent AI sidecar jobs. Default 1.
    #[serde(default = "default_ai_concurrent")]
    pub ai_max_concurrent: usize,
    /// Advisory AI memory budget (MiB, sum of distinct loaded
    /// models). Default 1536 — one Whisper/rembg model at a time.
    #[serde(default = "default_ai_budget")]
    pub ai_memory_budget_mb: u64,
}

fn default_cache_mb() -> u64 {
    64
}
fn default_cache_frames() -> usize {
    128
}
fn default_proxy_quality() -> String {
    // Fix2 (round 4): proxies are ON by default — preview plays the
    // 480p proxy while the export still uses the originals. The
    // bundled clips' proxies already exist on disk, so a fresh
    // launch uses them immediately; new media generates its proxy
    // in the background at load.
    "480p".to_string()
}
fn default_true() -> bool {
    true
}
fn default_export_threads() -> u32 {
    2
}
fn default_hwaccel() -> String {
    "auto".to_string()
}
fn default_ai_concurrent() -> usize {
    1
}
fn default_ai_budget() -> u64 {
    1536
}

impl Default for PerfSettings {
    fn default() -> Self {
        PerfSettings {
            cache_max_mb: default_cache_mb(),
            cache_max_frames: default_cache_frames(),
            proxy_quality: default_proxy_quality(),
            adaptive_enabled: default_true(),
            export_threads: default_export_threads(),
            hwaccel: default_hwaccel(),
            ai_max_concurrent: default_ai_concurrent(),
            ai_memory_budget_mb: default_ai_budget(),
        }
    }
}

/// Clamp + normalise settings (pure, unit-tested). Unknown enum
/// spellings fall back to the default instead of erroring.
pub fn validate_settings(mut s: PerfSettings) -> PerfSettings {
    s.cache_max_mb = s.cache_max_mb.clamp(8, 1024);
    s.cache_max_frames = s.cache_max_frames.clamp(8, 1024);
    if !matches!(s.proxy_quality.as_str(), "off" | "480p" | "720p") {
        s.proxy_quality = "480p".to_string();
    }
    s.export_threads = s.export_threads.clamp(1, 8);
    if !matches!(
        s.hwaccel.as_str(),
        "auto" | "software" | "vaapi" | "nvenc"
    ) {
        s.hwaccel = "auto".to_string();
    }
    s.ai_max_concurrent = s.ai_max_concurrent.clamp(1, 4);
    s.ai_memory_budget_mb = s.ai_memory_budget_mb.clamp(256, 16384);
    s
}

fn settings_path(cache_dir: &Path) -> PathBuf {
    cache_dir.join("perf-settings.json")
}

pub fn load_settings_from(cache_dir: &Path) -> PerfSettings {
    let raw = std::fs::read_to_string(settings_path(cache_dir)).unwrap_or_default();
    let parsed: PerfSettings = serde_json::from_str(&raw).unwrap_or_default();
    validate_settings(parsed)
}

pub fn save_settings_to(cache_dir: &Path, s: &PerfSettings) -> Result<(), String> {
    let _ = std::fs::create_dir_all(cache_dir);
    let pretty = serde_json::to_string_pretty(s).map_err(|e| format!("serialise settings: {e}"))?;
    std::fs::write(settings_path(cache_dir), pretty)
        .map_err(|e| format!("write settings: {e}"))?;
    Ok(())
}

// ------------------------------------------------------------ perf context
//
// Process-wide snapshot (cache dir + settings) so run_export — which
// has no AppHandle — can read settings and the cache dir. Initialised
// in run() setup with the real app data dir; batch mode and tests
// fall back to the same dir Tauri would use
// (~/.local/share/com.kiru.app).

#[derive(Debug, Clone)]
pub struct PerfCtx {
    pub cache_dir: PathBuf,
    pub settings: PerfSettings,
}

static PERF_CTX: std::sync::OnceLock<Mutex<PerfCtx>> = std::sync::OnceLock::new();

fn fallback_cache_dir() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/home/hatch".to_string());
    let xdg = std::env::var("XDG_DATA_HOME").unwrap_or_default();
    if !xdg.is_empty() {
        PathBuf::from(xdg).join("com.kiru.app")
    } else {
        PathBuf::from(home).join(".local").join("share").join("com.kiru.app")
    }
}

fn perf_ctx_lock() -> &'static Mutex<PerfCtx> {
    PERF_CTX.get_or_init(|| {
        let dir = fallback_cache_dir();
        let settings = load_settings_from(&dir);
        Mutex::new(PerfCtx { cache_dir: dir, settings })
    })
}

pub fn perf_ctx() -> PerfCtx {
    let guard = perf_ctx_lock().lock().unwrap_or_else(|e| e.into_inner());
    guard.clone()
}

/// Called once from run() setup with the real app data dir.
pub fn perf_ctx_init(cache_dir: PathBuf) {
    if PERF_CTX.get().is_some() {
        return;
    }
    let settings = load_settings_from(&cache_dir);
    let _ = PERF_CTX.set(Mutex::new(PerfCtx { cache_dir, settings }));
}

fn perf_ctx_set_settings(s: &PerfSettings) {
    let mut guard = perf_ctx_lock().lock().unwrap_or_else(|e| e.into_inner());
    guard.settings = s.clone();
}

pub fn proxies_dir_for(cache_dir: &Path) -> PathBuf {
    cache_dir.join("proxies")
}

pub fn overlay_proxy_dir_for(cache_dir: &Path) -> PathBuf {
    cache_dir.join("overlay-720p")
}

fn progress_dir_for(cache_dir: &Path) -> PathBuf {
    cache_dir.join("progress")
}

#[tauri::command]
pub fn get_perf_settings(app: AppHandle) -> PerfSettings {
    let dir = app_data_dir(&app);
    let s = load_settings_from(&dir);
    // Keep the process-wide snapshot in sync with what the UI read.
    perf_ctx_set_settings(&s);
    s
}

#[tauri::command]
pub fn set_perf_settings(app: AppHandle, settings: PerfSettings) -> Result<PerfSettings, String> {
    let s = validate_settings(settings);
    let dir = app_data_dir(&app);
    save_settings_to(&dir, &s)?;
    perf_ctx_set_settings(&s);
    apply_cache_limits(&s);
    Ok(s)
}

// ------------------------------------------------------------ hardware accel
//
// Phase 3/7: detect a USABLE encoder, never assume a GPU. ffmpeg
// lists vaapi/nvenc/qsv encoders at build time on this host, but
// there is no /dev/dri device and no nvidia-smi, so none of them can
// run here — detection requires the device, not just the encoder
// name. Cached per process (detection spawns subprocesses).

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwAccelInfo {
    pub available: bool,
    /// "none" | "vaapi" | "nvenc"
    pub kind: String,
    pub encoders: Vec<String>,
    pub reason: String,
}

static HWACCEL: std::sync::OnceLock<HwAccelInfo> = std::sync::OnceLock::new();

fn has_dri_render_node() -> bool {
    std::fs::read_dir("/dev/dri")
        .map(|rd| {
            rd.flatten().any(|e| {
                e.file_name().to_string_lossy().starts_with("renderD")
            })
        })
        .unwrap_or(false)
}

fn nvidia_smi_works() -> bool {
    Command::new("nvidia-smi")
        .arg("-L")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn detect_hwaccel_uncached() -> HwAccelInfo {
    let out = Command::new(ffmpeg_bin())
        .args(["-hide_banner", "-encoders"])
        .output();
    let text = out
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let mut encoders: Vec<String> = Vec::new();
    for name in ["h264_vaapi", "hevc_vaapi", "h264_nvenc", "hevc_nvenc", "h264_qsv"] {
        if text.contains(name) {
            encoders.push(name.to_string());
        }
    }
    let dri = has_dri_render_node();
    let nv = nvidia_smi_works();
    if encoders.iter().any(|e| e.ends_with("_nvenc")) && nv {
        return HwAccelInfo {
            available: true,
            kind: "nvenc".to_string(),
            encoders,
            reason: "NVIDIA GPU present (nvidia-smi works)".to_string(),
        };
    }
    if encoders.iter().any(|e| e.ends_with("_vaapi")) && dri {
        return HwAccelInfo {
            available: true,
            kind: "vaapi".to_string(),
            encoders,
            reason: "VA-API render node present under /dev/dri".to_string(),
        };
    }
    let mut reason = String::from("no usable GPU encoder: ");
    if encoders.is_empty() {
        reason.push_str("ffmpeg has no vaapi/nvenc/qsv encoders");
    } else if !dri && !nv {
        reason.push_str(&format!(
            "ffmpeg lists {} but there is no /dev/dri render node and nvidia-smi is not usable",
            encoders.join(", ")
        ));
    } else {
        reason.push_str("device check failed");
    }
    reason.push_str(" — software libx264 is the path here");
    HwAccelInfo {
        available: false,
        kind: "none".to_string(),
        encoders,
        reason,
    }
}

pub fn detect_hwaccel() -> HwAccelInfo {
    HWACCEL
        .get_or_init(detect_hwaccel_uncached)
        .clone()
}

/// Round 7: async command — first-call detection spawns
/// ffmpeg/nvidia-smi and must not block Tauri's main thread.
/// Invoke signature unchanged.
#[tauri::command]
pub async fn hwaccel_info() -> HwAccelInfo {
    tauri::async_runtime::spawn_blocking(detect_hwaccel)
        .await
        .unwrap_or_else(|_| HwAccelInfo {
            available: false,
            kind: "none".to_string(),
            encoders: Vec::new(),
            reason: "hwaccel detection task failed — software libx264".to_string(),
        })
}

/// The encoder choice for an export (pure, unit-tested).
#[derive(Debug, Clone)]
pub struct EncoderChoice {
    pub codec: String,
    /// e.g. ["-preset","superfast","-crf","20"] for libx264,
    /// ["-qp","20"] for vaapi, ["-preset","p4","-cq","20"] for nvenc.
    pub quality_args: Vec<String>,
    /// Extra filter to append after [vout] (vaapi needs an hwupload).
    pub hwupload_filter: Option<String>,
    pub vaapi_device: Option<String>,
    /// Read by the unit tests (and the Performance panel via
    /// hwaccel_info); the export itself only needs codec/args.
    #[allow(dead_code)]
    pub used_hwaccel: bool,
}

pub fn encoder_for(settings: &PerfSettings, detected: &HwAccelInfo) -> EncoderChoice {
    let want = settings.hwaccel.as_str();
    let use_kind = match want {
        "software" => "none",
        "vaapi" if detected.kind == "vaapi" => "vaapi",
        "nvenc" if detected.kind == "nvenc" => "nvenc",
        "auto" => detected.kind.as_str(),
        _ => "none", // explicit vaapi/nvenc requested but not detected -> safe fallback
    };
    match use_kind {
        "vaapi" => EncoderChoice {
            codec: "h264_vaapi".to_string(),
            quality_args: vec!["-qp".to_string(), "20".to_string()],
            hwupload_filter: Some("format=nv12,hwupload".to_string()),
            vaapi_device: Some("/dev/dri/renderD128".to_string()),
            used_hwaccel: true,
        },
        "nvenc" => EncoderChoice {
            codec: "h264_nvenc".to_string(),
            quality_args: vec![
                "-preset".to_string(),
                "p4".to_string(),
                "-cq".to_string(),
                "20".to_string(),
            ],
            hwupload_filter: None,
            vaapi_device: None,
            used_hwaccel: true,
        },
        _ => EncoderChoice {
            codec: "libx264".to_string(),
            quality_args: vec![
                "-preset".to_string(),
                "superfast".to_string(),
                "-crf".to_string(),
                "20".to_string(),
            ],
            hwupload_filter: None,
            vaapi_device: None,
            used_hwaccel: false,
        },
    }
}

// ------------------------------------------------------------ probe cache
//
// Phase 2: ffprobe costs ~90-160 ms per clip and used to run on every
// import, every app start (3 bundled clips, serial) and on every
// export validation. The cache is keyed by path + file mtime + size,
// so an edited/replaced file is never served stale. Bounded to 256
// entries; memory copy + a disk JSON for warm starts.

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ProbeEntry {
    mtime_secs: u64,
    mtime_nanos: u32,
    size: u64,
    info: ClipInfo,
}

struct ProbeCache {
    entries: HashMap<String, ProbeEntry>,
    order: VecDeque<String>,
    hits: u64,
    misses: u64,
    loaded: bool,
    last_save: Option<Instant>,
}

impl ProbeCache {
    fn new() -> Self {
        ProbeCache {
            entries: HashMap::new(),
            order: VecDeque::new(),
            hits: 0,
            misses: 0,
            loaded: false,
            last_save: None,
        }
    }
}

const MAX_PROBE_ENTRIES: usize = 256;

static PROBE_CACHE: std::sync::OnceLock<Mutex<ProbeCache>> = std::sync::OnceLock::new();

fn probe_cache() -> &'static Mutex<ProbeCache> {
    PROBE_CACHE.get_or_init(|| Mutex::new(ProbeCache::new()))
}

pub fn file_identity(path: &Path) -> Option<(u64, u32, u64)> {
    let m = std::fs::metadata(path).ok()?;
    let mt = m.modified().ok()?;
    let d = mt.duration_since(UNIX_EPOCH).ok()?;
    Some((d.as_secs(), d.subsec_nanos(), m.len()))
}

fn probe_cache_disk_path(cache_dir: &Path) -> PathBuf {
    cache_dir.join("probe-cache.json")
}

fn probe_cache_load_locked(cache: &mut ProbeCache, cache_dir: &Path) {
    if cache.loaded {
        return;
    }
    cache.loaded = true;
    let raw = match std::fs::read_to_string(probe_cache_disk_path(cache_dir)) {
        Ok(r) => r,
        Err(_) => return,
    };
    let map: HashMap<String, ProbeEntry> = serde_json::from_str(&raw).unwrap_or_default();
    for (k, v) in map.into_iter().take(MAX_PROBE_ENTRIES) {
        cache.order.push_back(k.clone());
        cache.entries.insert(k, v);
    }
}

fn probe_cache_save_locked(cache: &ProbeCache, cache_dir: &Path) {
    if cache.entries.is_empty() {
        return;
    }
    let _ = std::fs::create_dir_all(cache_dir);
    if let Ok(s) = serde_json::to_string(&cache.entries) {
        let _ = std::fs::write(probe_cache_disk_path(cache_dir), s);
    }
}

/// Cached probe lookup. Returns Some only when the file's mtime+size
/// still match the cached entry.
pub fn probe_cache_get(path: &str) -> Option<ClipInfo> {
    let (secs, nanos, size) = file_identity(Path::new(path))?;
    let ctx = perf_ctx();
    let mut cache = probe_cache().lock().unwrap_or_else(|e| e.into_inner());
    probe_cache_load_locked(&mut cache, &ctx.cache_dir);
    let hit = match cache.entries.get(path) {
        Some(e) if e.mtime_secs == secs && e.mtime_nanos == nanos && e.size == size => {
            Some(e.info.clone())
        }
        _ => None,
    };
    match hit {
        Some(info) => {
            cache.hits += 1;
            Some(info)
        }
        None => {
            cache.misses += 1;
            None
        }
    }
}

pub fn probe_cache_put(path: &str, info: &ClipInfo) {
    let Some((secs, nanos, size)) = file_identity(Path::new(path)) else {
        return;
    };
    let ctx = perf_ctx();
    let mut cache = probe_cache().lock().unwrap_or_else(|e| e.into_inner());
    probe_cache_load_locked(&mut cache, &ctx.cache_dir);
    if !cache.entries.contains_key(path) {
        cache.order.push_back(path.to_string());
    }
    cache.entries.insert(
        path.to_string(),
        ProbeEntry {
            mtime_secs: secs,
            mtime_nanos: nanos,
            size,
            info: info.clone(),
        },
    );
    while cache.entries.len() > MAX_PROBE_ENTRIES {
        if let Some(old) = cache.order.pop_front() {
            cache.entries.remove(&old);
        } else {
            break;
        }
    }
    // Throttled disk save: at most once per 5 s, so a burst of probes
    // (startup + validation) does not rewrite the file each time.
    let now = Instant::now();
    let due = cache
        .last_save
        .map(|t| now.duration_since(t) >= Duration::from_secs(5))
        .unwrap_or(true);
    if due {
        probe_cache_save_locked(&cache, &ctx.cache_dir);
        cache.last_save = Some(now);
    }
}

pub fn probe_cache_stats() -> (usize, u64, u64) {
    let cache = probe_cache().lock().unwrap_or_else(|e| e.into_inner());
    (cache.entries.len(), cache.hits, cache.misses)
}

fn probe_cache_clear() -> usize {
    let mut cache = probe_cache().lock().unwrap_or_else(|e| e.into_inner());
    let n = cache.entries.len();
    cache.entries.clear();
    cache.order.clear();
    n
}

// ------------------------------------------------------------ frame cache
//
// Phase 2: bounded LRU cache of decoded preview frames (JPEG bytes).
// Key = path + time + width. Bounded by BOTH byte budget and entry
// count from settings; eviction is LRU. This is the cache behind the
// `preview_frame` command (timeline hover preview) — a seek no longer
// re-decodes a frame ffmpeg already produced. No unbounded caches:
// every put prunes to the limits.

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameCacheStats {
    pub entries: usize,
    pub bytes: u64,
    pub max_bytes: u64,
    pub max_frames: usize,
    pub hits: u64,
    pub misses: u64,
    pub evicted: u64,
}

pub struct FrameCache {
    map: HashMap<String, (Vec<u8>, Instant)>,
    order: VecDeque<String>,
    bytes: u64,
    hits: u64,
    misses: u64,
    evicted: u64,
}

impl FrameCache {
    pub fn new() -> Self {
        FrameCache {
            map: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            hits: 0,
            misses: 0,
            evicted: 0,
        }
    }

    pub fn get(&mut self, key: &str) -> Option<Vec<u8>> {
        match self.map.get_mut(key) {
            Some((data, stamp)) => {
                *stamp = Instant::now();
                self.hits += 1;
                // Refresh LRU position.
                if let Some(pos) = self.order.iter().position(|k| k == key) {
                    self.order.remove(pos);
                }
                self.order.push_back(key.to_string());
                Some(data.clone())
            }
            None => {
                self.misses += 1;
                None
            }
        }
    }

    pub fn put(&mut self, key: String, data: Vec<u8>, max_bytes: u64, max_frames: usize) {
        if let Some((old, _)) = self.map.remove(&key) {
            self.bytes = self.bytes.saturating_sub(old.len() as u64);
            if let Some(pos) = self.order.iter().position(|k| *k == key) {
                self.order.remove(pos);
            }
        }
        self.bytes += data.len() as u64;
        self.map.insert(key.clone(), (data, Instant::now()));
        self.order.push_back(key);
        self.prune(max_bytes, max_frames);
    }

    pub fn prune(&mut self, max_bytes: u64, max_frames: usize) {
        while (self.bytes > max_bytes || self.map.len() > max_frames) && !self.order.is_empty() {
            if let Some(old) = self.order.pop_front() {
                if let Some((data, _)) = self.map.remove(&old) {
                    self.bytes = self.bytes.saturating_sub(data.len() as u64);
                    self.evicted += 1;
                }
            } else {
                break;
            }
        }
    }

    pub fn clear(&mut self) -> u64 {
        let freed = self.bytes;
        self.map.clear();
        self.order.clear();
        self.bytes = 0;
        freed
    }

    pub fn stats(&self, max_bytes: u64, max_frames: usize) -> FrameCacheStats {
        FrameCacheStats {
            entries: self.map.len(),
            bytes: self.bytes,
            max_bytes,
            max_frames,
            hits: self.hits,
            misses: self.misses,
            evicted: self.evicted,
        }
    }
}

static FRAME_CACHE: std::sync::OnceLock<Mutex<FrameCache>> = std::sync::OnceLock::new();

fn frame_cache() -> &'static Mutex<FrameCache> {
    FRAME_CACHE.get_or_init(|| Mutex::new(FrameCache::new()))
}

fn apply_cache_limits(settings: &PerfSettings) {
    let max_bytes = settings.cache_max_mb.saturating_mul(1024 * 1024);
    let mut cache = frame_cache().lock().unwrap_or_else(|e| e.into_inner());
    cache.prune(max_bytes, settings.cache_max_frames);
}

pub fn frame_cache_key(path: &str, t: f64, width: u32) -> String {
    // Round 7: canonical path + file identity (mtime secs/nanos +
    // size) in the key — replacing the file at the same path must
    // not serve the old file's cached frames. Time rounded to
    // 20 ms: two hovers 5 ms apart are the same frame.
    let canon = Path::new(path)
        .canonicalize()
        .map(|c| c.to_string_lossy().to_string())
        .unwrap_or_else(|_| path.to_string());
    let (secs, nanos, size) = file_identity(Path::new(path)).unwrap_or((0, 0, 0));
    hash_str(&format!(
        "{canon}|{secs}|{nanos}|{size}|{t:.2}|{width}"
    ))
}

/// Round 7 preview_frame allowlist: only files the app explicitly
/// opened (registered via register_media_path — probed clips,
/// loaded project clip/audio/mask/cutout paths, thumbnails,
/// export targets) or files under the bundled media / proxies /
/// overlay pre-scale / ai-rembg dirs may be frame-extracted.
/// Anything else on disk is refused, mirroring the media server.
fn preview_path_allowed(path: &Path, cache_dir: &Path) -> bool {
    let dirs = vec![
        bundled_media_dir(),
        proxies_dir_for(cache_dir),
        overlay_proxy_dir_for(cache_dir),
        rembg_dir_for(cache_dir),
    ];
    is_media_path_allowed(path, &dirs)
}

// Round 7 in-flight dedup: concurrent preview_frame calls for the
// same cache key share ONE ffmpeg decode. The first caller (the
// leader) produces; followers wait on the entry, then take the
// leader's result (the leader also fills the frame cache, so
// later callers hit it directly). Leader failure (including a
// panic in produce) clears the entry, so the next caller retries
// as a fresh leader instead of waiting forever.
struct InflightEntry<T> {
    state: Mutex<Option<Result<T, String>>>,
    done: std::sync::Condvar,
}

type InflightMap<T> = Mutex<HashMap<String, Arc<InflightEntry<T>>>>;

fn preview_inflight() -> &'static InflightMap<(Vec<u8>, bool)> {
    static MAP: std::sync::OnceLock<InflightMap<(Vec<u8>, bool)>> =
        std::sync::OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Run `produce` deduped by `key` over `map`. Returns the value
/// and whether this caller was the leader. Followers' closures
/// are dropped unrun. Pure coordination over an injected closure,
/// unit-tested without ffmpeg.
fn deduped<T, F>(
    map: &InflightMap<T>,
    key: &str,
    produce: F,
) -> Result<(T, bool), String>
where
    T: Clone,
    F: FnOnce() -> Result<T, String>,
{
    let (entry, leader) = {
        let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
        match guard.get(key) {
            Some(existing) => (existing.clone(), false),
            None => {
                let entry = Arc::new(InflightEntry {
                    state: Mutex::new(None),
                    done: std::sync::Condvar::new(),
                });
                guard.insert(key.to_string(), entry.clone());
                (entry, true)
            }
        }
    };
    if !leader {
        let mut state = entry.state.lock().unwrap_or_else(|e| e.into_inner());
        while state.is_none() {
            state = entry
                .done
                .wait(state)
                .unwrap_or_else(|e| e.into_inner());
        }
        return state
            .clone()
            .expect("inflight state set before notify")
            .map(|v| (v, false));
    }
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(produce))
        .unwrap_or_else(|_| Err("deduped producer panicked".to_string()));
    {
        let mut state = entry.state.lock().unwrap_or_else(|e| e.into_inner());
        *state = Some(result.clone());
    }
    entry.done.notify_all();
    {
        // Clear the entry (success or failure): the frame cache
        // serves later callers, and a failure must not poison
        // retries. Only remove our own entry.
        let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
        if guard
            .get(key)
            .map_or(false, |current| Arc::ptr_eq(current, &entry))
        {
            guard.remove(key);
        }
    }
    result.map(|v| (v, true))
}

// Round 7: cap concurrent preview ffmpeg decodes at ~2 — a scrub
// storm must not spawn unbounded decoders on the 1.5-CPU share.
// Followers in the dedup above never hold a permit.
const MAX_PREVIEW_FFMPEG: usize = 2;

struct PreviewPermit;

fn preview_permit_state() -> &'static (Mutex<usize>, std::sync::Condvar) {
    static STATE: std::sync::OnceLock<(Mutex<usize>, std::sync::Condvar)> =
        std::sync::OnceLock::new();
    STATE.get_or_init(|| (Mutex::new(0), std::sync::Condvar::new()))
}

fn acquire_preview_permit() -> PreviewPermit {
    let (lock, cvar) = preview_permit_state();
    let mut running = lock.lock().unwrap_or_else(|e| e.into_inner());
    while *running >= MAX_PREVIEW_FFMPEG {
        running = cvar.wait(running).unwrap_or_else(|e| e.into_inner());
    }
    *running += 1;
    PreviewPermit
}

impl Drop for PreviewPermit {
    fn drop(&mut self) {
        let (lock, cvar) = preview_permit_state();
        let mut running = lock.lock().unwrap_or_else(|e| e.into_inner());
        *running = running.saturating_sub(1);
        cvar.notify_one();
    }
}

fn base64_encode(data: &[u8]) -> String {
    const ALPH: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(ALPH[(n >> 18 & 63) as usize] as char);
        out.push(ALPH[(n >> 12 & 63) as usize] as char);
        out.push(if chunk.len() > 1 { ALPH[(n >> 6 & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { ALPH[(n & 63) as usize] as char } else { '=' });
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFrame {
    pub data_url: String,
    pub cached: bool,
    pub cache: FrameCacheStats,
}

/// Extract one frame at `t` (seconds), scaled to `width`, as a JPEG
/// data URL — served from the bounded LRU frame cache when possible.
/// `-ss` before `-i` is a fast keyframe seek; the frame is decoded
/// once and then reused for every later hover/scrub at that time.
/// Async + spawn_blocking (round 6): the ffmpeg decode runs off
/// Tauri's invoke thread, so a slow seek cannot stall other
/// commands; the blocking body is preview_frame_blocking.
#[tauri::command]
pub async fn preview_frame(path: String, t: f64, width: u32) -> Result<PreviewFrame, String> {
    tauri::async_runtime::spawn_blocking(move || preview_frame_blocking(path, t, width))
        .await
        .map_err(|e| format!("preview_frame task failed: {e}"))?
}

fn preview_frame_blocking(path: String, t: f64, width: u32) -> Result<PreviewFrame, String> {
    let width = width.clamp(160, 960);
    let t = if t.is_finite() && t > 0.0 { t } else { 0.0 };
    if !Path::new(&path).exists() {
        return Err(format!("preview_frame: no such file: {path}"));
    }
    let ctx = perf_ctx();
    // Round 7 allowlist (see preview_path_allowed).
    if !preview_path_allowed(Path::new(&path), &ctx.cache_dir) {
        return Err(format!(
            "preview_frame: path not opened in KIRU: {path}"
        ));
    }
    let max_bytes = ctx.settings.cache_max_mb.saturating_mul(1024 * 1024);
    let max_frames = ctx.settings.cache_max_frames;
    let key = frame_cache_key(&path, t, width);
    {
        let mut cache = frame_cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(bytes) = cache.get(&key) {
            let stats = cache.stats(max_bytes, max_frames);
            return Ok(PreviewFrame {
                data_url: format!("data:image/jpeg;base64,{}", base64_encode(&bytes)),
                cached: true,
                cache: stats,
            });
        }
    }
    // Deduped decode: one leader runs ffmpeg (under the ~2-wide
    // permit cap) and fills the cache; followers wait for its
    // result. The leader re-checks the cache first — a previous
    // leader may have filled it between our miss and our claim.
    let key2 = key.clone();
    let path2 = path.clone();
    let ((bytes, from_cache), leader) = deduped(preview_inflight(), &key, move || {
        {
            let mut cache = frame_cache().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(bytes) = cache.get(&key2) {
                return Ok((bytes, true));
            }
        }
        let _permit = acquire_preview_permit();
        let out = Command::new(ffmpeg_bin())
            .args([
                "-y", "-v", "error",
                "-ss", &format!("{:.3}", t),
                "-i", &path2,
                "-frames:v", "1",
                "-vf", &format!("scale={width}:-1"),
                "-q:v", "5",
                "-f", "image2pipe", "-",
            ])
            .output()
            .map_err(|e| format!("preview_frame ffmpeg failed to run: {e}"))?;
        if !out.status.success() || out.stdout.len() < 3 || out.stdout[0] != 0xFF || out.stdout[1] != 0xD8 {
            return Err(format!(
                "preview_frame ffmpeg failed for {path2} at {t}s: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        let bytes = out.stdout;
        let mut cache = frame_cache().lock().unwrap_or_else(|e| e.into_inner());
        cache.put(key2, bytes.clone(), max_bytes, max_frames);
        Ok((bytes, false))
    })?;
    let stats = {
        let cache = frame_cache().lock().unwrap_or_else(|e| e.into_inner());
        cache.stats(max_bytes, max_frames)
    };
    Ok(PreviewFrame {
        data_url: format!("data:image/jpeg;base64,{}", base64_encode(&bytes)),
        cached: from_cache || !leader,
        cache: stats,
    })
}

#[tauri::command]
pub fn frame_cache_stats() -> FrameCacheStats {
    let ctx = perf_ctx();
    let max_bytes = ctx.settings.cache_max_mb.saturating_mul(1024 * 1024);
    let cache = frame_cache().lock().unwrap_or_else(|e| e.into_inner());
    cache.stats(max_bytes, ctx.settings.cache_max_frames)
}

// ------------------------------------------------------------ managed jobs
//
// One registry for every cancellable background child process
// (proxy generation + AI sidecars). The worker thread owns the
// Child and polls try_wait(); cancel takes the Child out of the
// shared slot and kills it. Locks are held only briefly, never
// across a wait — a cancel can never deadlock behind a running job.

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobStatus {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub status: String, // running | done | error | cancelled
    pub progress: f64,  // 0..1, -1 = unknown
    pub output: Option<String>,
    pub error: Option<String>,
}

struct JobRecord {
    status: JobStatus,
    child: Arc<Mutex<Option<std::process::Child>>>,
    cancel_requested: Arc<AtomicBool>,
}

static JOBS: std::sync::OnceLock<Mutex<HashMap<String, JobRecord>>> =
    std::sync::OnceLock::new();

fn jobs_map() -> &'static Mutex<HashMap<String, JobRecord>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock_jobs_map(
    map: &'static Mutex<HashMap<String, JobRecord>>,
) -> std::sync::MutexGuard<'static, HashMap<String, JobRecord>> {
    map.lock().unwrap_or_else(|e| e.into_inner())
}

fn new_job_id(kind: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}-{}", kind, hash_str(&format!("{kind}{nanos}")))
}

fn read_progress_file(path: &Path, total_ms: u64) -> f64 {
    let raw = match std::fs::read_to_string(path) {
        Ok(r) => r,
        Err(_) => return -1.0,
    };
    for line in raw.lines().rev() {
        if let Some(v) = line.strip_prefix("out_time_ms=") {
            if let Ok(ms) = v.trim().parse::<u64>() {
                if total_ms > 0 {
                    return (ms as f64 / total_ms as f64).clamp(0.0, 1.0);
                }
            }
        }
        if line.trim() == "progress=end" {
            return 1.0;
        }
    }
    -1.0
}

/// Drain one piped stream on its own thread, keeping the last few
/// lines (capped). A verbose child used to fill the 64 KB pipe and
/// hang forever — the old worker only reaped the pipes AFTER the
/// child exited, which never happened — so the pipes are drained
/// concurrently from the moment the child spawns. Returns the tail
/// buffer + a flag set when the stream hits EOF.
fn spawn_drainer<R: std::io::Read + Send + 'static>(
    pipe: Option<R>,
) -> (Arc<Mutex<VecDeque<String>>>, Arc<AtomicBool>) {
    let tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
    let done = Arc::new(AtomicBool::new(false));
    if let Some(p) = pipe {
        let tail2 = tail.clone();
        let done2 = done.clone();
        std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(p);
            let mut line = String::new();
            loop {
                line.clear();
                match std::io::BufRead::read_line(&mut reader, &mut line) {
                    Ok(0) => break, // EOF: child exited / pipes closed
                    Ok(_) => {
                        let mut t = tail2.lock().unwrap_or_else(|e| e.into_inner());
                        t.push_back(line.trim_end().to_string());
                        while t.len() > 8 {
                            t.pop_front();
                        }
                    }
                    Err(_) => break,
                }
            }
            done2.store(true, Ordering::SeqCst);
        });
    } else {
        done.store(true, Ordering::SeqCst);
    }
    (tail, done)
}

/// Spawn a managed child job. `finish` runs once, after the status
/// is final, with true when the child exited 0 (used by the AI
/// manager to release the model session). Returns the job id.
/// `timeout` (None = no limit) kills a job that runs past it — a
/// hung sidecar must end in "error: timed out", never in a forever
/// "running" row.
fn spawn_managed_job(
    kind: &str,
    label: &str,
    mut cmd: std::process::Command,
    progress_path: Option<PathBuf>,
    total_ms: u64,
    timeout: Option<Duration>,
    finish: Option<Box<dyn FnOnce(bool) + Send>>,
) -> Result<String, String> {
    let id = new_job_id(kind);
    let child_slot: Arc<Mutex<Option<std::process::Child>>> =
        Arc::new(Mutex::new(None));
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let timed_out_flag = Arc::new(AtomicBool::new(false));
    {
        let mut map = lock_jobs_map(jobs_map());
        // Bound the registry: finished jobs past 32 are pruned (same
        // bound as the export jobs map — an unbounded map is a leak).
        if map.len() >= 64 {
            let finished: Vec<String> = map
                .iter()
                .filter(|(_, r)| r.status.status != "running")
                .map(|(k, _)| k.clone())
                .collect();
            for k in finished.iter().take(map.len().saturating_sub(32)) {
                map.remove(k);
            }
        }
        map.insert(
            id.clone(),
            JobRecord {
                status: JobStatus {
                    id: id.clone(),
                    kind: kind.to_string(),
                    label: label.to_string(),
                    status: "running".to_string(),
                    progress: -1.0,
                    output: None,
                    error: None,
                },
                child: child_slot.clone(),
                cancel_requested: cancel_flag.clone(),
            },
        );
    }
    let mut child = match cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            // Round 9: the record was inserted BEFORE spawn, so a
            // spawn failure left a forever-"running" job — for AI
            // jobs that wedged ai_running_jobs at max and every
            // later AI job was refused as "busy" until restart.
            let mut map = lock_jobs_map(jobs_map());
            map.remove(&id);
            return Err(format!("spawn {label}: {e}"));
        }
    };
    // Drain stdout/stderr on their own threads from the start (see
    // spawn_drainer): a child that logs verbosely must never wedge
    // on a full pipe.
    let (out_tail, out_done) = spawn_drainer(child.stdout.take());
    let (err_tail, err_done) = spawn_drainer(child.stderr.take());
    {
        let mut slot = child_slot.lock().unwrap_or_else(|e| e.into_inner());
        *slot = Some(child);
    }
    // Round 9: a cancel that landed while spawning (child slot
    // still empty) set the flag but found no child to kill; honour
    // it now instead of running the job to completion.
    if cancel_flag.load(Ordering::SeqCst) {
        let mut slot = child_slot.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut c) = slot.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
    let id2 = id.clone();
    let started = Instant::now();
    let timed_out_flag2 = timed_out_flag.clone();
    std::thread::spawn(move || {
        let mut exit_ok = false;
        let mut err_text: Option<String> = None;
        loop {
            // Timeout: kill a hung child instead of polling forever.
            if let Some(t) = timeout {
                if started.elapsed() > t {
                    timed_out_flag2.store(true, Ordering::SeqCst);
                    let mut slot = child_slot.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(mut c) = slot.take() {
                        let _ = c.kill();
                        let _ = c.wait();
                    }
                    err_text = Some(format!(
                        "job timed out after {}s (killed)",
                        t.as_secs()
                    ));
                    break;
                }
            }
            // Brief lock, then release: cancel can take the child
            // while we sleep between polls.
            let outcome: Option<Result<std::process::ExitStatus, String>> = {
                let mut slot = child_slot.lock().unwrap_or_else(|e| e.into_inner());
                match slot.as_mut() {
                    Some(c) => match c.try_wait() {
                        Ok(Some(s)) => Some(Ok(s)),
                        Ok(None) => None,
                        Err(e) => Some(Err(e.to_string())),
                    },
                    None => {
                        // Cancel took the child out to kill it.
                        break;
                    }
                }
            };
            match outcome {
                Some(Ok(status)) => {
                    exit_ok = status.success();
                    if !exit_ok {
                        err_text = Some(format!("exit status {status}"));
                    }
                    break;
                }
                Some(Err(e)) => {
                    err_text = Some(e);
                    break;
                }
                None => {
                    if let Some(pp) = &progress_path {
                        let p = read_progress_file(pp, total_ms);
                        if p >= 0.0 {
                            let mut map = lock_jobs_map(jobs_map());
                            if let Some(rec) = map.get_mut(&id2) {
                                rec.status.progress = p;
                            }
                        }
                    }
                    std::thread::sleep(Duration::from_millis(150));
                }
            }
        }
        // The child has exited (try_wait reaps it); drop the slot
        // entry and give the drainers a moment to flush the last
        // lines — the error tail comes from their buffers now, not
        // from a post-exit wait_with_output (which could never run
        // while the child was wedged on a full pipe).
        {
            let mut slot = child_slot.lock().unwrap_or_else(|e| e.into_inner());
            let _ = slot.take();
        }
        for _ in 0..20 {
            if out_done.load(Ordering::SeqCst) && err_done.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let tail = {
            let err = err_tail.lock().unwrap_or_else(|e| e.into_inner());
            let out = out_tail.lock().unwrap_or_else(|e| e.into_inner());
            let pick = if !err.is_empty() { &*err } else { &*out };
            pick.iter().cloned().collect::<Vec<_>>().join("\n")
        };
        let cancelled = cancel_flag.load(Ordering::SeqCst);
        let timed_out = timed_out_flag2.load(Ordering::SeqCst);
        {
            let mut map = lock_jobs_map(jobs_map());
            if let Some(rec) = map.get_mut(&id2) {
                rec.status.status = if cancelled {
                    "cancelled".to_string()
                } else if exit_ok && !timed_out {
                    "done".to_string()
                } else {
                    "error".to_string()
                };
                if !exit_ok && !cancelled {
                    rec.status.error = Some(if tail.is_empty() {
                        err_text.unwrap_or_else(|| "unknown error".to_string())
                    } else if let Some(e) = err_text {
                        format!("{e}\n{tail}")
                    } else {
                        tail
                    });
                }
                if cancelled {
                    rec.status.progress = 0.0;
                } else if exit_ok && !timed_out {
                    rec.status.progress = 1.0;
                }
            }
        }
        if let Some(f) = finish {
            f(exit_ok && !cancelled && !timed_out);
        }
    });
    Ok(id)
}

#[tauri::command]
pub fn job_status(job_id: String) -> Option<JobStatus> {
    let map = lock_jobs_map(jobs_map());
    map.get(&job_id).map(|r| r.status.clone())
}

/// Rust-only: kills a managed job (proxy / AI sidecar) by id.
/// NOT exposed to the frontend — an arbitrary id here could kill
/// any running managed job. The frontend cancels AI jobs through
/// `cancel_ai_job` (lib.rs), which first checks the id belongs to
/// this app's AI-job registry. Exports live in a separate registry
/// (lib.rs ExportJob) and were never reachable from here.
pub fn cancel_job(job_id: String) -> Result<bool, String> {
    let map = lock_jobs_map(jobs_map());
    let Some(rec) = map.get(&job_id) else {
        return Ok(false);
    };
    if rec.status.status != "running" {
        return Ok(false);
    }
    rec.cancel_requested.store(true, Ordering::SeqCst);
    let mut slot = rec.child.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut child) = slot.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    // Round 9: true even when the slot was empty — either the job
    // is still spawning (spawn_managed_job honours the flag right
    // after inserting the child) or the worker already reaped it
    // and will mark it cancelled. The old false told callers the
    // cancel failed while the flag was in fact set.
    Ok(true)
}

// ------------------------------------------------------------ proxies (Phase 6)
//
// Low-res editing proxies, generated in the background on a worker
// thread. Preview/scrub use them; EXPORT ALWAYS USES ORIGINALS —
// validate_project + run_export reject any proxy path (see
// assert_no_proxy_sources), so a proxy can never leak into an
// export by accident. Files are content-addressed
// (<hash>-<quality>.mp4, hash covers path+mtime+size+quality), so
// re-generating the same proxy is a no-op and there are no
// duplicates. Audio is kept (AAC 128k) so preview sound still works.

pub fn proxy_dimensions(quality: &str) -> Option<(u32, u32)> {
    match quality {
        "480p" => Some((854, 480)),
        "720p" => Some((1280, 720)),
        _ => None,
    }
}

pub fn proxy_file_for(src: &Path, quality: &str, cache_dir: &Path) -> PathBuf {
    let (secs, nanos, size) = file_identity(src).unwrap_or((0, 0, 0));
    let key = format!(
        "{}|{}|{}|{}|{}",
        src.display(),
        secs,
        nanos,
        size,
        quality
    );
    proxies_dir_for(cache_dir).join(format!("{}-{}.mp4", hash_str(&key), quality))
}

/// True when `path` is inside one of the generated-cache dirs
/// under the app data dir (proxies/, overlay-720p/, ai/,
/// progress/). Such files are transient, prunable working files —
/// never user media — so they must never be a clip/audio source in
/// an export. (The rembg mask is the one exception: it legitimately
/// lives under ai/rembg/, so mask/cutout paths are checked with
/// is_proxy_or_overlay_path instead — see assert_no_proxy_sources.)
pub fn is_generated_cache_path(path: &Path) -> bool {
    let ctx = perf_ctx();
    let canon = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    ["proxies", "overlay-720p", "ai", "progress"]
        .iter()
        .any(|d| {
            let dir = ctx.cache_dir.join(d);
            let dcanon = dir.canonicalize().unwrap_or(dir);
            canon.starts_with(&dcanon)
        })
}

/// True when `path` is inside proxies/ or overlay-720p/ — the
/// generated dirs a background-removal mask/cutout must never come
/// from (a mask is a grayscale matte, not a proxy or an overlay).
pub fn is_proxy_or_overlay_path(path: &Path) -> bool {
    let ctx = perf_ctx();
    let canon = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    ["proxies", "overlay-720p"].iter().any(|d| {
        let dir = ctx.cache_dir.join(d);
        let dcanon = dir.canonicalize().unwrap_or(dir);
        canon.starts_with(&dcanon)
    })
}

/// Phase 6 guard — NEVER export generated cache files by accident.
/// Called from validate_project (GUI + batch) and from run_export
/// (direct callers that bypass validation). Covers clip + audio
/// sources against every generated-cache dir (not just proxies/),
/// and the background-removal mask/cutout paths, which were never
/// checked at all — a mask pointing at a proxy would have exported
/// nonsense instead of erroring.
pub fn assert_no_proxy_sources(project: &Project) -> Result<(), String> {
    for c in &project.clips {
        if is_generated_cache_path(Path::new(&c.src)) {
            return Err(format!(
                "clip '{}' uses a generated cache file as its source ({}) — proxy / overlay pre-scale / ai/ outputs are working files, not media; re-link the original file (or copy the file out of the KIRU cache folder first)",
                c.label, c.src
            ));
        }
        if let Some(bg) = &c.bg_removal {
            for (what, p) in [("mask", &bg.mask_path), ("cutout", &bg.cutout_path)] {
                if !p.is_empty() && is_proxy_or_overlay_path(Path::new(p)) {
                    return Err(format!(
                        "clip '{}' background-removal {} ({}) is a generated proxy/overlay file, not a mask — run \"Remove background\" again",
                        c.label, what, p
                    ));
                }
            }
        }
    }
    for a in &project.audio_clips {
        if is_generated_cache_path(Path::new(&a.src)) {
            return Err(format!(
                "audio clip '{}' uses a generated cache file as its source ({}) — proxy / overlay pre-scale / ai/ outputs are working files, not media; re-link the original file",
                a.label, a.src
            ));
        }
    }
    Ok(())
}


// ------------------------------------------------- atomic proxy publication
//
// Round 7 code-judge fix: editing proxies and overlay pre-scales
// used to be written by ffmpeg directly to their final cache path,
// while readiness was mere existence (ensure_proxy / proxy_for) or
// nonzero size + mtime (overlay_proxy_fresh). A reader during
// generation — or after a crash/kill mid-write — could be handed a
// truncated file as if ready, and overlay_for_export could select
// a half-written overlay during deferred regeneration. Generation
// now writes a unique temp file in the SAME directory and
// publishes it with an atomic rename, so the final path only ever
// holds a complete file (during overlay regeneration, the previous
// complete file stays in place until the rename). Temp names end
// in `.part`, never `.mp4`, so list_proxies / delete_proxies and
// every readiness check (all keyed on the exact final path) ignore
// them; ffmpeg gets an explicit `-f mp4` because it cannot infer
// the muxer from the `.part` extension.

/// In-flight generation claims keyed by final output path; the
/// value is the managed job id once known (editing proxies), or
/// None while spawning / for synchronous overlay generation.
/// Dedupes concurrent generation of the same target: the first
/// caller leads, later callers are followers and must not spawn a
/// second writer for the same final path.
type GenerationClaims = Mutex<HashMap<String, Option<String>>>;

enum GenerationClaim {
    Leader,
    Follower(Option<String>),
}

fn generation_claims() -> &'static GenerationClaims {
    static CLAIMS: std::sync::OnceLock<GenerationClaims> = std::sync::OnceLock::new();
    CLAIMS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn claim_generation(map: &GenerationClaims, key: &str) -> GenerationClaim {
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    match guard.get(key) {
        Some(job_id) => GenerationClaim::Follower(job_id.clone()),
        None => {
            guard.insert(key.to_string(), None);
            GenerationClaim::Leader
        }
    }
}

fn set_generation_job(map: &GenerationClaims, key: &str, job_id: &str) {
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(slot) = guard.get_mut(key) {
        *slot = Some(job_id.to_string());
    }
}

fn release_generation(map: &GenerationClaims, key: &str) {
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard.remove(key);
}

/// Round 9 (proxy follower jobId:null window): the leader claims
/// with job_id None and only fills it after spawn, so a follower
/// arriving in between got jobId:null + proxyPath:null. The
/// frontend polls only the ids it collected, so it finished
/// polling instantly, refreshed the proxy map before the proxy
/// existed, and never switched the preview over. A follower now
/// waits briefly for the leader to publish its job id (spawn is
/// milliseconds; 2 s is generous) and returns that id. If the
/// claim disappears first (leader failed / already published),
/// returns None and the caller re-checks proxy existence.
fn wait_for_generation_job(
    map: &GenerationClaims,
    key: &str,
    timeout: Duration,
) -> Option<String> {
    let started = Instant::now();
    loop {
        {
            let guard = map.lock().unwrap_or_else(|e| e.into_inner());
            match guard.get(key) {
                Some(Some(id)) => return Some(id.clone()),
                Some(None) => {}
                None => return None,
            }
        }
        if started.elapsed() >= timeout {
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Unique temp path beside `final_path` (same directory, so the
/// publish rename is atomic on one filesystem). The `.part`
/// suffix keeps it invisible to every `*.mp4` listing and to the
/// exact-final-path readiness checks.
fn unique_temp_path(final_path: &Path) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let name = final_path
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or_else(|| "proxy".to_string());
    let tmp_name = format!(".{name}.tmp-{}-{nanos}-{n}.part", std::process::id());
    match final_path.parent() {
        Some(dir) => dir.join(tmp_name),
        None => PathBuf::from(tmp_name),
    }
}

/// Publish a completed temp file onto its final path with an
/// atomic rename. The fallback (remove + rename) only runs where
/// rename refuses to replace an existing file (Windows); the
/// brief absence makes readers fall back to the original media,
/// never to a partial file.
fn publish_temp_file(temp: &Path, final_path: &Path) -> std::io::Result<()> {
    match std::fs::rename(temp, final_path) {
        Ok(()) => Ok(()),
        Err(e) => {
            if final_path.exists() {
                std::fs::remove_file(final_path)?;
                std::fs::rename(temp, final_path)
            } else {
                Err(e)
            }
        }
    }
}

/// Remove stale `.part` temp files (crash/kill leftovers) older
/// than `max_age` from a cache dir. Only direct non-symlink
/// children are touched (same prune safety as delete_proxies_in);
/// a live generation's temp is far younger than the callers'
/// max_age, so it is never swept. Returns files removed.
fn cleanup_stale_temp_files(dir: &Path, max_age: Duration) -> usize {
    let Some(base) = canonical_non_symlink_dir(dir) else {
        return 0;
    };
    let mut names: Vec<std::ffi::OsString> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&base) {
        for e in rd.flatten() {
            let name = e.file_name();
            if !name.to_string_lossy().ends_with(".part") {
                continue;
            }
            let p = e.path();
            if !is_direct_non_symlink_child(&base, &p, false) {
                continue;
            }
            let stale = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.elapsed().ok())
                .map(|age| age > max_age)
                .unwrap_or(false);
            if stale {
                names.push(name);
            }
        }
    }
    let mut removed = 0usize;
    for name in names {
        let target = base.join(&name);
        if is_direct_non_symlink_child(&base, &target, false)
            && std::fs::remove_file(&target).is_ok()
        {
            removed += 1;
        }
    }
    removed
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyEnsure {
    pub job_id: Option<String>,
    pub proxy_path: Option<String>,
    pub note: String,
}

#[tauri::command]
pub fn ensure_proxy(_app: AppHandle, path: String, quality: String) -> Result<ProxyEnsure, String> {
    let Some((w, _h)) = proxy_dimensions(&quality) else {
        return Err(format!("unknown proxy quality '{quality}' (want 480p or 720p)"));
    };
    let src = PathBuf::from(&path);
    if !src.exists() {
        return Err(format!("proxy source not found: {path}"));
    }
    let ctx = perf_ctx();
    // A source already at/below the proxy width needs no proxy.
    if let Some(info) = probe_cache_get(&path).or_else(|| probe_clip_blocking(path.clone()).ok()) {
        if info.width > 0 && info.width <= w {
            return Ok(ProxyEnsure {
                job_id: None,
                proxy_path: None,
                note: format!("source is already {}px wide — no proxy needed", info.width),
            });
        }
    }
    let out = proxy_file_for(&src, &quality, &ctx.cache_dir);
    if out.exists() {
        register_media_path(&out);
        return Ok(ProxyEnsure {
            job_id: None,
            proxy_path: Some(out.to_string_lossy().to_string()),
            note: "proxy already exists".to_string(),
        });
    }
    // Dedup: claim this target before spawning, so concurrent
    // ensure_proxy calls for the same output share one generation
    // (the old scan of running jobs raced: two callers could both
    // see no running job and both spawn writers). The claim is
    // held until the temp file is published (or generation fails),
    // so a follower can never observe a partial final-path file.
    let out_str = out.to_string_lossy().to_string();
    if let GenerationClaim::Follower(job_id) = claim_generation(generation_claims(), &out_str) {
        // Round 9: resolve the leader's job id instead of handing
        // back the null-window value (see wait_for_generation_job).
        let job_id = match job_id {
            Some(id) => Some(id),
            None => wait_for_generation_job(
                generation_claims(),
                &out_str,
                Duration::from_secs(2),
            ),
        };
        // Claim vanished with no id: the leader either published
        // (proxy now exists) or failed — say which, so the caller
        // does not poll a job that will never report.
        if job_id.is_none() && out.exists() {
            register_media_path(&out);
            return Ok(ProxyEnsure {
                job_id: None,
                proxy_path: Some(out_str),
                note: "proxy already exists".to_string(),
            });
        }
        return Ok(ProxyEnsure {
            job_id,
            proxy_path: None,
            note: "proxy generation already running".to_string(),
        });
    }
    // Leader. Re-check existence: a previous generation may have
    // published between our first check and the claim (it releases
    // its claim only after publishing, so holding the claim now
    // means any earlier publish is already visible).
    if out.exists() {
        release_generation(generation_claims(), &out_str);
        register_media_path(&out);
        return Ok(ProxyEnsure {
            job_id: None,
            proxy_path: Some(out_str),
            note: "proxy already exists".to_string(),
        });
    }
    let _ = std::fs::create_dir_all(proxies_dir_for(&ctx.cache_dir));
    let _ = std::fs::create_dir_all(progress_dir_for(&ctx.cache_dir));
    // Sweep crash/kill leftovers; a live temp is far younger than
    // an hour (proxy jobs time out at 30 minutes).
    cleanup_stale_temp_files(&proxies_dir_for(&ctx.cache_dir), Duration::from_secs(3600));
    let total_ms = probe_cache_get(&path)
        .map(|i| (i.duration * 1000.0) as u64)
        .unwrap_or(0);
    let progress_path = progress_dir_for(&ctx.cache_dir)
        .join(format!("proxy-{}.progress", hash_str(&out_str)));
    // ffmpeg writes a unique temp file beside the target; the
    // finish callback publishes it by atomic rename on success
    // and removes it on failure/cancel/timeout, so the final path
    // only ever holds a complete proxy.
    let temp = unique_temp_path(&out);
    let mut cmd = std::process::Command::new(ffmpeg_bin());
    cmd.args([
        "-y", "-v", "error",
        "-i", &path,
        "-vf", &format!("scale={w}:-2"),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k",
        "-movflags", "+faststart",
        "-progress", &progress_path.to_string_lossy(),
        "-f", "mp4",
        &temp.to_string_lossy(),
    ]);
    // The job id is only known after spawn; share it with the
    // finish callback so a publish failure can mark the job error
    // (its status is already final when finish runs).
    let job_id_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let finish_slot = job_id_slot.clone();
    let finish_temp = temp.clone();
    let finish_out = out.clone();
    let finish_key = out_str.clone();
    let finish = Box::new(move |ok: bool| {
        if ok {
            match publish_temp_file(&finish_temp, &finish_out) {
                Ok(()) => register_media_path(&finish_out),
                Err(e) => {
                    let _ = std::fs::remove_file(&finish_temp);
                    if let Some(id) = finish_slot
                        .lock()
                        .unwrap_or_else(|err| err.into_inner())
                        .clone()
                    {
                        let mut map = lock_jobs_map(jobs_map());
                        if let Some(rec) = map.get_mut(&id) {
                            rec.status.status = "error".to_string();
                            rec.status.progress = 0.0;
                            rec.status.error =
                                Some(format!("proxy publish (rename) failed: {e}"));
                        }
                    }
                }
            }
        } else {
            let _ = std::fs::remove_file(&finish_temp);
        }
        release_generation(generation_claims(), &finish_key);
    });
    let id = match spawn_managed_job(
        "proxy",
        &format!("proxy {quality} for {}", src.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default()),
        cmd,
        Some(progress_path),
        total_ms,
        Some(Duration::from_secs(1800)),
        Some(finish),
    ) {
        Ok(id) => id,
        Err(e) => {
            release_generation(generation_claims(), &out_str);
            return Err(e);
        }
    };
    set_generation_job(generation_claims(), &out_str, &id);
    {
        *job_id_slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(id.clone());
    }
    {
        // Record the output path on the job so the UI can find it,
        // and so the media server can serve it when done.
        let mut map = lock_jobs_map(jobs_map());
        if let Some(rec) = map.get_mut(&id) {
            rec.status.output = Some(out_str.clone());
        }
    }
    register_media_path(&out);
    Ok(ProxyEnsure {
        job_id: Some(id),
        proxy_path: None,
        note: "proxy generation started in the background".to_string(),
    })
}

#[tauri::command]
pub fn proxy_for(app: AppHandle, path: String, quality: String) -> Option<String> {
    let _ = app;
    if proxy_dimensions(&quality).is_none() {
        return None;
    }
    let ctx = perf_ctx();
    let out = proxy_file_for(Path::new(&path), &quality, &ctx.cache_dir);
    if out.exists() {
        register_media_path(&out);
        Some(out.to_string_lossy().to_string())
    } else {
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyInfo {
    pub src_hash: String,
    pub quality: String,
    pub path: String,
    pub size_mb: f64,
}

#[tauri::command]
pub fn list_proxies(app: AppHandle) -> Vec<ProxyInfo> {
    let _ = app;
    let ctx = perf_ctx();
    let dir = proxies_dir_for(&ctx.cache_dir);
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) != Some("mp4") {
                continue;
            }
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
            let (hash, quality) = match stem.rsplit_once('-') {
                Some((h, q)) => (h.to_string(), q.to_string()),
                None => (stem.clone(), "?".to_string()),
            };
            let size_mb = e.metadata().map(|m| m.len() as f64 / 1_048_576.0).unwrap_or(0.0);
            out.push(ProxyInfo {
                src_hash: hash,
                quality,
                path: p.to_string_lossy().to_string(),
                size_mb,
            });
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResult {
    pub deleted: usize,
    pub freed_mb: f64,
}

/// Canonical path of `dir` when it exists, is a directory, and is
/// not itself a symlink (round 6 prune safety): a symlinked cache
/// dir must not redirect deletions elsewhere. Ancestor symlinks
/// (e.g. /tmp on some hosts) are followed by design — they
/// canonicalise away into the returned base, and round-7 deletes
/// go through that canonical base (base_canon.join(name)) after a
/// fresh is_direct_non_symlink_child re-check, so only the child
/// entry is guarded, not a hostile ancestor re-point mid-prune.
pub(crate) fn canonical_non_symlink_dir(dir: &Path) -> Option<PathBuf> {
    let ft = std::fs::symlink_metadata(dir).ok()?.file_type();
    if ft.is_symlink() || !ft.is_dir() {
        return None;
    }
    std::fs::canonicalize(dir).ok()
}

/// True when `p` is a direct, non-symlink child of the canonical
/// base dir, of the wanted kind (dir vs regular file). Symlinked
/// children are never followed or deleted by the prunes.
pub(crate) fn is_direct_non_symlink_child(base_canon: &Path, p: &Path, want_dir: bool) -> bool {
    let Ok(ft) = std::fs::symlink_metadata(p).map(|m| m.file_type()) else {
        return false;
    };
    if ft.is_symlink() || ft.is_dir() != want_dir || (!want_dir && !ft.is_file()) {
        return false;
    }
    std::fs::canonicalize(p)
        .map(|c| c.parent() == Some(base_canon))
        .unwrap_or(false)
}

/// Delete direct non-symlink *.mp4 files under `dir`.
/// Returns (deleted, bytes freed). Pure over a path for tests.
fn delete_proxies_in(dir: &Path) -> (usize, u64) {
    let Some(base) = canonical_non_symlink_dir(dir) else {
        return (0, 0);
    };
    // Collect first, then delete (round 7 TOCTOU, mirroring
    // prune_rembg_dirs): re-check each entry immediately before
    // deleting and delete via the canonical base path.
    let mut names: Vec<std::ffi::OsString> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&base) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) != Some("mp4") {
                continue;
            }
            if is_direct_non_symlink_child(&base, &p, false) {
                names.push(e.file_name());
            }
        }
    }
    let mut deleted = 0usize;
    let mut freed: u64 = 0;
    for name in names {
        let target = base.join(&name);
        if !is_direct_non_symlink_child(&base, &target, false) {
            continue;
        }
        let len = std::fs::symlink_metadata(&target).map(|m| m.len()).unwrap_or(0);
        if std::fs::remove_file(&target).is_ok() {
            deleted += 1;
            freed += len;
        }
    }
    (deleted, freed)
}

#[tauri::command]
pub fn delete_proxies(app: AppHandle) -> Result<DeleteResult, String> {
    let _ = app;
    let ctx = perf_ctx();
    let dir = proxies_dir_for(&ctx.cache_dir);
    let (deleted, freed) = delete_proxies_in(&dir);
    Ok(DeleteResult {
        deleted,
        freed_mb: freed as f64 / 1_048_576.0,
    })
}

// ------------------------------------------------------------ rembg outputs
//
// Each rembg job writes sampled PNGs + mask.mp4 + a ProRes
// cutout.mov under ai/rembg/<hash>/ — hundreds of MB per job, and
// nothing ever deleted them. Two controls, mirroring proxies:
//   * automatic prune at job start: keep the newest 3 job dirs and
//     cap the total at 1 GiB (oldest goes first);
//   * `delete_rembg_outputs` (Performance panel / Background
//     section): delete every rembg job dir, like `delete_proxies`.

pub fn rembg_dir_for(cache_dir: &Path) -> PathBuf {
    cache_dir.join("ai").join("rembg")
}

/// Total bytes under `dir`, recursively (best-effort: unreadable
/// entries count as 0). Symlinks are skipped entirely — never
/// followed, never counted (round 6): a symlinked subtree is not
/// cache bytes the prune can free.
fn dir_bytes(dir: &Path) -> u64 {
    if std::fs::symlink_metadata(dir)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(true)
    {
        return 0;
    }
    let mut total = 0u64;
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let p = e.path();
            if ft.is_dir() {
                total += dir_bytes(&p);
            } else if ft.is_file() {
                total += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    total
}

/// Delete rembg job dirs under `base` until at most `keep_newest`
/// remain and their total size is at most `max_bytes` (oldest
/// first by mtime). Returns (dirs deleted, bytes freed). Pure over
/// a path, so unit tests can run it on a temp dir.
pub fn prune_rembg_dirs(base: &Path, keep_newest: usize, max_bytes: u64) -> (usize, u64) {
    let Some(base_canon) = canonical_non_symlink_dir(base) else {
        return (0, 0);
    };
    let mut dirs: Vec<(PathBuf, u64, u64)> = Vec::new(); // (path, mtime_secs, bytes)
    if let Ok(rd) = std::fs::read_dir(base) {
        for e in rd.flatten() {
            let p = e.path();
            if !is_direct_non_symlink_child(&base_canon, &p, true) {
                continue;
            }
            let mtime = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            dirs.push((p.clone(), mtime, dir_bytes(&p)));
        }
    }
    // Oldest first (mtime, then path for a deterministic tie-break).
    dirs.sort_by(|a, b| (a.1, a.2).cmp(&(b.1, b.2)).then(a.0.cmp(&b.0)));
    let mut total: u64 = dirs.iter().map(|d| d.2).sum();
    let mut deleted = 0usize;
    let mut freed = 0u64;
    let mut idx = 0;
    while idx < dirs.len()
        && (dirs.len() - deleted > keep_newest || total > max_bytes)
    {
        let (p, _, bytes) = &dirs[idx];
        // Re-check right before deleting (the entry could have
        // been swapped for a symlink since the scan), and delete
        // via the canonical base path (round 7).
        let target = p
            .file_name()
            .map(|name| base_canon.join(name))
            .unwrap_or_else(|| p.clone());
        if is_direct_non_symlink_child(&base_canon, &target, true)
            && std::fs::remove_dir_all(&target).is_ok()
        {
            deleted += 1;
            freed += *bytes;
            total = total.saturating_sub(*bytes);
        }
        idx += 1;
    }
    (deleted, freed)
}

/// How many rembg job dirs exist + their total size (for the UI).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RembgInfo {
    pub dirs: usize,
    pub size_mb: f64,
}

#[tauri::command]
pub fn list_rembg_outputs(app: AppHandle) -> RembgInfo {
    let _ = app;
    let dir = rembg_dir_for(&perf_ctx().cache_dir);
    let mut n = 0usize;
    let mut bytes = 0u64;
    if let Some(base) = canonical_non_symlink_dir(&dir) {
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                if is_direct_non_symlink_child(&base, &e.path(), true) {
                    n += 1;
                    bytes += dir_bytes(&e.path());
                }
            }
        }
    }
    RembgInfo {
        dirs: n,
        size_mb: bytes as f64 / 1_048_576.0,
    }
}

/// Delete every direct non-symlink job dir under `dir`.
/// Returns (deleted, bytes freed). Pure over a path for tests.
fn delete_rembg_outputs_in(dir: &Path) -> (usize, u64) {
    let Some(base) = canonical_non_symlink_dir(dir) else {
        return (0, 0);
    };
    // Collect first, then delete (round 7 TOCTOU, mirroring
    // prune_rembg_dirs): re-check each entry immediately before
    // deleting and delete via the canonical base path.
    let mut names: Vec<std::ffi::OsString> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&base) {
        for e in rd.flatten() {
            if is_direct_non_symlink_child(&base, &e.path(), true) {
                names.push(e.file_name());
            }
        }
    }
    let mut deleted = 0usize;
    let mut freed: u64 = 0;
    for name in names {
        let target = base.join(&name);
        if !is_direct_non_symlink_child(&base, &target, true) {
            continue;
        }
        let bytes = dir_bytes(&target);
        if std::fs::remove_dir_all(&target).is_ok() {
            deleted += 1;
            freed += bytes;
        }
    }
    (deleted, freed)
}

/// Delete every rembg job dir (mask videos, ProRes cutouts and
/// sampled frames). Mirrors `delete_proxies`. Projects that point
/// at a deleted mask fail validation afterwards with "run Remove
/// background again" instead of silently exporting the background
/// back in — that is the honest outcome, not a silent one.
#[tauri::command]
pub fn delete_rembg_outputs(app: AppHandle) -> Result<DeleteResult, String> {
    let _ = app;
    let dir = rembg_dir_for(&perf_ctx().cache_dir);
    let (deleted, freed) = delete_rembg_outputs_in(&dir);
    Ok(DeleteResult {
        deleted,
        freed_mb: freed as f64 / 1_048_576.0,
    })
}

// ------------------------------------------------------------ overlay 720p pre-scale
//
// Phase 3 (#5): overlays ship at 1920x1080 and the export decodes
// them at full res, then scales to 720p per frame. A 720p copy is
// generated ONCE (background thread, `-threads 1` so it does not
// fight the UI) and cached under overlay-720p/; the export uses it
// when it is ready and falls back to the original otherwise —
// generation never stalls an export. lightleak is already 1280x720
// and is left alone.

pub fn overlay_proxy_file(overlay: &str, cache_dir: &Path) -> PathBuf {
    // Round 7 filename version bump (-720p-v2): pre-cap proxies
    // (e.g. an uncapped 60 s fire pre-scale from before the 10 s
    // trim cap) must not be reused — the new name forces one
    // regeneration under the cap. Stale -720p.mp4 files are left
    // on disk unused (delete_proxies does not cover this dir).
    overlay_proxy_dir_for(cache_dir).join(format!("{overlay}-720p-v2.mp4"))
}

/// Input-side trim for long overlays (pure, unit-tested): the
/// export loops the overlay (`-stream_loop -1`), so a 10 s pre-scale
/// covers any clip. Capping at 10 s keeps the one-time fire
/// pre-scale to ~40 s instead of ~240 s (measured on this host for
/// the full 60 s file, threads=1) and ~5 MB instead of ~28 MB.
fn overlay_proxy_trim_args(duration: f64) -> Vec<String> {
    if duration > 10.0 {
        vec!["-t".to_string(), "10".to_string()]
    } else {
        vec![]
    }
}

fn overlay_inflight() -> &'static InflightMap<PathBuf> {
    static MAP: std::sync::OnceLock<InflightMap<PathBuf>> = std::sync::OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Generate the 720p copy of one overlay source (synchronous).
/// Returns the proxy path, or an error (caller falls back to the
/// original — this must never fail an export). Concurrent calls
/// for the same overlay dedupe onto one generation (followers
/// wait for the leader's result), and ffmpeg writes a unique temp
/// file published by atomic rename, so overlay_for_export can
/// never select a truncated overlay: during regeneration the
/// previous complete file (or no file) is what readers see, and
/// overlay_proxy_fresh decides from that complete file alone.
pub fn generate_overlay_proxy(src: &Path, overlay: &str, cache_dir: &Path) -> Result<PathBuf, String> {
    let out = overlay_proxy_file(overlay, cache_dir);
    let key = out.to_string_lossy().to_string();
    let src = src.to_path_buf();
    let cache_dir = cache_dir.to_path_buf();
    let (path, _leader) = deduped(overlay_inflight(), &key, move || {
        let dir = overlay_proxy_dir_for(&cache_dir);
        let _ = std::fs::create_dir_all(&dir);
        cleanup_stale_temp_files(&dir, Duration::from_secs(3600));
        let dur = probe_cache_get(&src.to_string_lossy())
            .or_else(|| probe_clip_blocking(src.to_string_lossy().to_string()).ok())
            .map(|i| i.duration)
            .unwrap_or(0.0);
        let temp = unique_temp_path(&out);
        let mut args: Vec<String> = vec![
            "-y".to_string(),
            "-v".to_string(),
            "error".to_string(),
            "-threads".to_string(),
            "1".to_string(),
        ];
        args.extend(overlay_proxy_trim_args(dur));
        args.extend([
            "-i".to_string(),
            src.to_string_lossy().to_string(),
            "-vf".to_string(),
            "scale=1280:720".to_string(),
            "-c:v".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            "veryfast".to_string(),
            "-crf".to_string(),
            "23".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
            "-an".to_string(),
            "-f".to_string(),
            "mp4".to_string(),
            temp.to_string_lossy().to_string(),
        ]);
        let status = Command::new(ffmpeg_bin()).args(&args).status();
        match status {
            Ok(st) if st.success() => match publish_temp_file(&temp, &out) {
                Ok(()) => Ok(out),
                Err(e) => {
                    let _ = std::fs::remove_file(&temp);
                    Err(format!("overlay proxy publish (rename) failed: {e}"))
                }
            },
            Ok(_) => {
                let _ = std::fs::remove_file(&temp);
                Err("overlay proxy ffmpeg failed".to_string())
            }
            Err(e) => {
                let _ = std::fs::remove_file(&temp);
                Err(format!("overlay proxy ffmpeg failed to run: {e}"))
            }
        }
    })?;
    Ok(path)
}

fn overlay_proxy_fresh(src: &Path, proxy: &Path) -> bool {
    let (Some(sm), Some(pm)) = (std::fs::metadata(src).ok(), std::fs::metadata(proxy).ok()) else {
        return false;
    };
    if pm.len() == 0 {
        return false;
    }
    let (Ok(st), Ok(pt)) = (sm.modified(), pm.modified()) else {
        return false;
    };
    pt >= st
}

/// The overlay file chosen for an export plus whether its chain
/// no-ops may be skipped (round 7).
pub struct OverlayExportChoice {
    pub path: PathBuf,
    /// True only when the probe confirms the chosen file is
    /// already 1280x720, SAR 1:1, 30fps — then scale/setsar/fps
    /// in the overlay chain are no-ops and are skipped
    /// (byte-identical). Unknown SAR/fps never skips.
    pub skip_scale_setsar_fps: bool,
}

fn overlay_chain_is_noop(info: &ClipInfo) -> bool {
    info.width == 1280
        && info.height == 720
        && (info.fps - 30.0).abs() < 0.01
        && info.sample_aspect_ratio == "1:1"
}

fn probe_overlay_file(path: &Path) -> Option<ClipInfo> {
    probe_cache_get(&path.to_string_lossy())
        .or_else(|| probe_clip_blocking(path.to_string_lossy().to_string()).ok())
}

/// The overlay to use in an export: the cached 720p pre-scale
/// when ready, else the original (never a failure). A source
/// already <= 720p is used as-is. None only when the overlay name
/// does not resolve to a bundled file.
pub fn overlay_for_export(
    overlay: &str,
    media_dir: &Path,
    ctx: &PerfCtx,
) -> Option<OverlayExportChoice> {
    let src = overlay_file(overlay, media_dir)?;
    // Already <= 720p high? Only skip the pre-scale when the
    // source is 720p or smaller — probe is cached, so this is a
    // stat + map lookup in steady state.
    if let Some(info) = probe_overlay_file(&src) {
        if info.height <= 720 && info.width <= 1280 {
            return Some(OverlayExportChoice {
                skip_scale_setsar_fps: overlay_chain_is_noop(&info),
                path: src,
            });
        }
    }
    let proxy = overlay_proxy_file(overlay, &ctx.cache_dir);
    if overlay_proxy_fresh(&src, &proxy) {
        register_media_path(&proxy);
        let skip = probe_overlay_file(&proxy)
            .map(|info| overlay_chain_is_noop(&info))
            .unwrap_or(false);
        Some(OverlayExportChoice {
            path: proxy,
            skip_scale_setsar_fps: skip,
        })
    } else {
        Some(OverlayExportChoice {
            path: src,
            skip_scale_setsar_fps: false,
        })
    }
}

/// Background thread: build any missing 720p overlay copies.
/// Called once at startup (fire is 60 s, so this runs ~10-20 s in
/// the background on this host) and from the Performance panel.
pub fn ensure_overlay_proxies_background(media_dir: PathBuf, ctx: PerfCtx) {
    std::thread::spawn(move || {
        for overlay in ["fire", "particles", "explosion", "lightleak"] {
            let Some(src) = overlay_file(overlay, &media_dir) else {
                continue;
            };
            let proxy = overlay_proxy_file(overlay, &ctx.cache_dir);
            if overlay_proxy_fresh(&src, &proxy) {
                continue;
            }
            let needs = probe_cache_get(&src.to_string_lossy())
                .or_else(|| probe_clip_blocking(src.to_string_lossy().to_string()).ok())
                .map(|i| i.height > 720 || i.width > 1280)
                .unwrap_or(true);
            if !needs {
                continue;
            }
            let _ = generate_overlay_proxy(&src, overlay, &ctx.cache_dir);
        }
    });
}

#[tauri::command]
pub fn ensure_overlay_proxies_cmd(app: AppHandle) -> Result<String, String> {
    let media = bundled_media_dir();
    let ctx = PerfCtx {
        cache_dir: app_data_dir(&app),
        settings: load_settings_from(&app_data_dir(&app)),
    };
    ensure_overlay_proxies_background(media, ctx);
    Ok("overlay 720p pre-scale started in the background".to_string())
}

// ------------------------------------------------------------ AI resources (Phase 5)
//
// The manager Part A plugs into. Rules enforced here, in one place:
//  * Lazy load: a model counts as "loaded" only while a job for it
//    runs. Nothing is loaded at startup; no model downloads at
//    install. First use downloads (Part A sidecar shows progress).
//  * Session reuse: refcounted models. Two jobs for the same model
//    share one loaded session — the memory budget counts distinct
//    loaded models once, not once per job.
//  * Budgets: max concurrent jobs (default 1) + advisory memory
//    budget (default 1536 MiB). A job that would exceed either is
//    refused with a plain error instead of starting and OOMing.
//  * Async + cancelable: every job is a sidecar child process in
//    the managed-jobs registry; cancel kills it.
//  * Release after use: when a job finishes, its refcount drops;
//    at zero the model is unloaded (the sidecar process exits and
//    frees its RAM — Whisper ~1-1.5 GiB peak, rembg u2net ~1.5 GiB).
//  * Quantized models: the sidecar uses faster-whisper int8
//    (Part A, RESEARCH4 §2.1) and ONNX Runtime; this module does not
//    embed an inference runtime and never picks a model itself.
//
// Estimates are the RESEARCH4 measured peaks, rounded up.

pub fn ai_model_estimate_mb(model: &str, kind: &str) -> u64 {
    // RESEARCH4 measured/published peaks, rounded up. Whisper small
    // int8 is 1,477 MB in the faster-whisper project's own benchmark
    // (RESEARCH4 §2.1), so all three Whisper sizes fit the 1536 MiB
    // default budget. isnet-general-use has the same weight-size
    // class as u2net (~178 MB vs ~176 MB) and no measured peak, so
    // it is estimated the same until measured. CorridorKey's number
    // is HOST RAM for the launcher/torch process — its ~6 GB is
    // VRAM, gated separately by Part A's GPU check, not this budget.
    match (kind, model) {
        ("whisper", "tiny.en") | ("whisper", "tiny") => 1500,
        ("whisper", "base.en") | ("whisper", "base") => 1500,
        ("whisper", "small.en") | ("whisper", "small") => 1500,
        ("rembg", "u2net") => 1500,
        ("rembg", "isnet-general-use") => 1500,
        ("rembg", "u2netp") => 500,
        ("mediapipe", _) => 100,
        ("corridorkey", _) => 2000,
        _ => 1000,
    }
}

/// Pure budget predicate (unit-tested): a second job for an
/// already-loaded model adds no memory (session reuse).
pub fn ai_budget_allows(used_mb: u64, est_mb: u64, already_loaded: bool, budget_mb: u64) -> bool {
    let extra = if already_loaded { 0 } else { est_mb };
    used_mb.saturating_add(extra) <= budget_mb
}

struct AiModelState {
    kind: String,
    refcount: usize,
    est_mb: u64,
}

static AI_MODELS: std::sync::OnceLock<Mutex<HashMap<String, AiModelState>>> =
    std::sync::OnceLock::new();

fn ai_models() -> &'static Mutex<HashMap<String, AiModelState>> {
    AI_MODELS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn ai_models_lock() -> std::sync::MutexGuard<'static, HashMap<String, AiModelState>> {
    ai_models().lock().unwrap_or_else(|e| e.into_inner())
}

fn ai_used_mb_locked(models: &HashMap<String, AiModelState>) -> u64 {
    models.values().map(|m| m.est_mb).sum()
}

fn ai_running_jobs() -> usize {
    let map = lock_jobs_map(jobs_map());
    map.values()
        .filter(|r| r.status.kind.starts_with("ai:") && r.status.status == "running")
        .count()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelStatus {
    pub model: String,
    pub kind: String,
    pub loaded: bool,
    pub refcount: usize,
    pub est_mb: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStatus {
    pub models: Vec<AiModelStatus>,
    pub running_jobs: usize,
    pub max_concurrent: usize,
    pub budget_mb: u64,
    pub used_mb: u64,
}

#[tauri::command]
pub fn ai_status() -> AiStatus {
    let ctx = perf_ctx();
    let models = ai_models_lock();
    let mut list: Vec<AiModelStatus> = models
        .iter()
        .map(|(name, m)| AiModelStatus {
            model: name.clone(),
            kind: m.kind.clone(),
            loaded: m.refcount > 0,
            refcount: m.refcount,
            est_mb: m.est_mb,
        })
        .collect();
    list.sort_by(|a, b| a.model.cmp(&b.model));
    let used = ai_used_mb_locked(&models);
    AiStatus {
        models: list,
        running_jobs: ai_running_jobs(),
        max_concurrent: ctx.settings.ai_max_concurrent,
        budget_mb: ctx.settings.ai_memory_budget_mb,
        used_mb: used,
    }
}

/// Start an AI sidecar job (Part A calls this with its sidecar
/// command, e.g. the faster-whisper or rembg venv python). The
/// process is tracked, budgeted and cancelable; the model session
/// is acquired for the job's lifetime and released when it ends.
///
/// Rust-only: NOT a Tauri command — it takes an arbitrary program +
/// args, so it must never be invocable from the frontend. Part A
/// launchers (lib.rs) call it directly.
///
/// Race fix: the running/budget check used to run under the
/// AI-models lock and the spawn under the jobs-map lock, so two
/// concurrent invokes could both pass the check and both spawn.
/// The whole reserve (check + refcount + spawn) now runs under one
/// dedicated lock, so the second caller sees the first job already
/// running and is refused.
static AI_START_LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();

fn ai_start_lock() -> &'static Mutex<()> {
    AI_START_LOCK.get_or_init(|| Mutex::new(()))
}

pub fn ai_start_job(
    model: String,
    kind: String,
    program: String,
    args: Vec<String>,
) -> Result<String, String> {
    // One critical section for check + reserve + spawn.
    let _guard = ai_start_lock().lock().unwrap_or_else(|e| e.into_inner());
    if program.trim().is_empty() {
        return Err("ai_start_job: empty program".to_string());
    }
    let ctx = perf_ctx();
    let est = ai_model_estimate_mb(&model, &kind);
    {
        let mut models = ai_models_lock();
        if ai_running_jobs() >= ctx.settings.ai_max_concurrent {
            return Err(format!(
                "AI busy: {} job(s) already running (max {}) — wait or cancel one",
                ai_running_jobs(),
                ctx.settings.ai_max_concurrent
            ));
        }
        let already_loaded = models.contains_key(&model);
        let used = ai_used_mb_locked(&models);
        if !ai_budget_allows(used, est, already_loaded, ctx.settings.ai_memory_budget_mb) {
            return Err(format!(
                "AI memory budget exceeded: {model} needs ~{est} MiB, {used} MiB already used of {} MiB budget",
                ctx.settings.ai_memory_budget_mb
            ));
        }
        let entry = models.entry(model.clone()).or_insert(AiModelState {
            kind: kind.clone(),
            refcount: 0,
            est_mb: est,
        });
        entry.refcount += 1;
    }
    let mut cmd = std::process::Command::new(&program);
    cmd.args(&args);
    let model2 = model.clone();
    let id = spawn_managed_job(
        &format!("ai:{kind}"),
        &format!("AI {kind} ({model})"),
        cmd,
        None,
        0,
        // AI sidecars are long (rembg ~4 min for a 5 s clip,
        // CorridorKey longer) but must still end: 2 h, then killed.
        Some(Duration::from_secs(7200)),
        Some(Box::new(move |_ok| {
            // Release after use: drop the refcount; at zero the
            // session is gone (sidecar exited, RAM freed).
            let mut models = ai_models_lock();
            if let Some(m) = models.get_mut(&model2) {
                m.refcount = m.refcount.saturating_sub(1);
                if m.refcount == 0 {
                    models.remove(&model2);
                }
            }
        })),
    );
    if let Err(e) = id {
        // Spawn failed: undo the acquire so the model is not leaked
        // as "loaded" forever.
        let mut models = ai_models_lock();
        if let Some(m) = models.get_mut(&model) {
            m.refcount = m.refcount.saturating_sub(1);
            if m.refcount == 0 {
                models.remove(&model);
            }
        }
        return Err(e);
    }
    id
}

/// Kill every running AI job and drop all model sessions. Returns
/// the number of jobs cancelled.
#[tauri::command]
pub fn ai_release_all() -> usize {
    let ids: Vec<String> = {
        let map = lock_jobs_map(jobs_map());
        map.values()
            .filter(|r| r.status.kind.starts_with("ai:") && r.status.status == "running")
            .map(|r| r.status.id.clone())
            .collect()
    };
    let mut n = 0;
    for id in ids {
        if cancel_job(id).unwrap_or(false) {
            n += 1;
        }
    }
    // Refcounts are dropped by the finish hooks; clear any stale
    // entries (e.g. a job whose spawn failed after acquire) so the
    // budget is not wedged.
    {
        let mut models = ai_models_lock();
        models.retain(|_, m| m.refcount > 0);
    }
    n
}

// ------------------------------------------------------------ stats + release (Phase 7)

fn read_rss_mb() -> u64 {
    // /proc/self/statm: field 2 = resident pages.
    let raw = std::fs::read_to_string("/proc/self/statm").unwrap_or_default();
    let pages: u64 = raw
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    pages * 4096 / 1_048_576
}

fn read_meminfo_mb() -> (u64, u64) {
    let raw = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let mut total = 0u64;
    let mut avail = 0u64;
    for line in raw.lines() {
        let mut it = line.split_whitespace();
        match it.next() {
            Some("MemTotal:") => total = it.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0) / 1024,
            Some("MemAvailable:") => avail = it.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0) / 1024,
            _ => {}
        }
    }
    (total, avail)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PerfStats {
    pub app_rss_mb: u64,
    pub sys_total_mb: u64,
    pub sys_available_mb: u64,
    pub frame_cache: FrameCacheStats,
    pub probe_cache_entries: usize,
    pub probe_hits: u64,
    pub probe_misses: u64,
    pub proxies: usize,
    pub proxy_mb: f64,
    pub media_conns: usize,
    pub hwaccel: String,
}

#[tauri::command]
pub fn perf_stats() -> PerfStats {
    let ctx = perf_ctx();
    let (total, avail) = read_meminfo_mb();
    let (entries, hits, misses) = probe_cache_stats();
    let proxies = list_proxies_for_stats(&ctx.cache_dir);
    PerfStats {
        app_rss_mb: read_rss_mb(),
        sys_total_mb: total,
        sys_available_mb: avail,
        frame_cache: frame_cache_stats(),
        probe_cache_entries: entries,
        probe_hits: hits,
        probe_misses: misses,
        proxies: proxies.0,
        proxy_mb: proxies.1,
        media_conns: super::media_conn_count(),
        hwaccel: detect_hwaccel().kind,
    }
}

fn list_proxies_for_stats(cache_dir: &Path) -> (usize, f64) {
    let dir = proxies_dir_for(cache_dir);
    let mut n = 0usize;
    let mut bytes: u64 = 0;
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("mp4") {
                n += 1;
                bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    (n, bytes as f64 / 1_048_576.0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseResult {
    pub freed_frame_bytes: u64,
    pub frame_entries_cleared: usize,
    pub probe_entries_cleared: usize,
}

/// Phase 7 idle release: drop the frame cache and the in-memory
/// probe cache (the disk probe cache is kept — it is the warm-start
/// cache). Called by the frontend after 60 s idle, and from the
/// Performance panel's "Clear caches" button.
#[tauri::command]
pub fn release_caches() -> ReleaseResult {
    let frame_entries = {
        let mut cache = frame_cache().lock().unwrap_or_else(|e| e.into_inner());
        let n = cache.map.len();
        let freed = cache.clear();
        (n, freed)
    };
    let probe_n = probe_cache_clear();
    ReleaseResult {
        freed_frame_bytes: frame_entries.1,
        frame_entries_cleared: frame_entries.0,
        probe_entries_cleared: probe_n,
    }
}

// ------------------------------------------------------------ tests

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_validation_clamps() {
        let s = validate_settings(PerfSettings {
            cache_max_mb: 0,
            cache_max_frames: 99999,
            proxy_quality: "4k".to_string(),
            adaptive_enabled: true,
            export_threads: 99,
            hwaccel: "cuda".to_string(),
            ai_max_concurrent: 0,
            ai_memory_budget_mb: 1,
        });
        assert_eq!(s.cache_max_mb, 8);
        assert_eq!(s.cache_max_frames, 1024);
        assert_eq!(s.proxy_quality, "480p");
        assert_eq!(s.export_threads, 8);
        assert_eq!(s.hwaccel, "auto");
        assert_eq!(s.ai_max_concurrent, 1);
        assert_eq!(s.ai_memory_budget_mb, 256);
    }

    #[test]
    fn default_proxy_quality_is_480p() {
        // Fix2 (round 4): proxies on by default for preview.
        assert_eq!(PerfSettings::default().proxy_quality, "480p");
    }

    #[test]
    fn hwaccel_detection_is_software_on_this_host() {
        // No /dev/dri, no nvidia-smi: detection must say software,
        // even though ffmpeg lists vaapi/nvenc encoders at build time.
        let d = detect_hwaccel();
        assert!(!d.available, "expected no usable GPU, got {:?}", d);
        assert_eq!(d.kind, "none");
    }

    #[test]
    fn encoder_selection_software_and_vaapi() {
        let settings = PerfSettings::default();
        let none = HwAccelInfo {
            available: false,
            kind: "none".to_string(),
            encoders: vec!["h264_vaapi".to_string()],
            reason: "test".to_string(),
        };
        let enc = encoder_for(&settings, &none);
        assert_eq!(enc.codec, "libx264");
        assert!(!enc.used_hwaccel);
        assert!(enc.hwupload_filter.is_none());
        let vaapi = HwAccelInfo {
            available: true,
            kind: "vaapi".to_string(),
            encoders: vec!["h264_vaapi".to_string()],
            reason: "test".to_string(),
        };
        let enc2 = encoder_for(&settings, &vaapi);
        assert_eq!(enc2.codec, "h264_vaapi");
        assert!(enc2.used_hwaccel);
        assert!(enc2.hwupload_filter.is_some());
        // Explicit software always wins over a detected GPU.
        let mut sw = PerfSettings::default();
        sw.hwaccel = "software".to_string();
        assert_eq!(encoder_for(&sw, &vaapi).codec, "libx264");
    }

    #[test]
    fn frame_cache_evicts_lru_by_bytes_and_count() {
        let mut c = FrameCache::new();
        // 3 frames of 10 bytes, budget 25 bytes / 2 frames: the
        // oldest must go on either bound.
        c.put("a".into(), vec![0u8; 10], 25, 2);
        c.put("b".into(), vec![0u8; 10], 25, 2);
        assert_eq!(c.map.len(), 2);
        c.put("c".into(), vec![0u8; 10], 25, 2);
        assert_eq!(c.map.len(), 2);
        assert!(c.map.get("a").is_none(), "LRU entry 'a' should be evicted");
        assert!(c.map.get("b").is_some());
        assert!(c.map.get("c").is_some());
        // Touching b makes a the eviction victim next time... (b is
        // already gone-safe) — touch c, add d, b must go.
        let _ = c.get("c");
        c.put("d".into(), vec![0u8; 10], 25, 2);
        assert!(c.map.get("b").is_none());
        assert!(c.map.get("c").is_some());
        assert!(c.map.get("d").is_some());
        assert!(c.evicted >= 2);
        // Byte budget: 10-byte frames, 15-byte budget keeps 1.
        let mut c2 = FrameCache::new();
        c2.put("x".into(), vec![0u8; 10], 15, 10);
        c2.put("y".into(), vec![0u8; 10], 15, 10);
        assert_eq!(c2.map.len(), 1);
        assert!(c2.map.get("x").is_none());
        // Clear frees everything.
        assert_eq!(c2.clear(), 10);
        assert_eq!(c2.map.len(), 0);
    }

    #[test]
    fn proxy_filename_is_deterministic_and_quality_scoped() {
        let dir = std::env::temp_dir().join("kiru-perf-test-proxies");
        let _ = std::fs::create_dir_all(&dir);
        let src = std::env::temp_dir().join("kiru-perf-test-src.mp4");
        std::fs::write(&src, b"fake").unwrap();
        let a = proxy_file_for(&src, "480p", &dir);
        let b = proxy_file_for(&src, "480p", &dir);
        let c = proxy_file_for(&src, "720p", &dir);
        assert_eq!(a, b, "same input must give the same proxy path (dedup)");
        assert_ne!(a, c, "quality must scope the filename");
        assert!(a.to_string_lossy().contains("-480p.mp4"));
        let _ = std::fs::remove_file(&src);
    }

    #[test]
    fn ai_model_estimates_match_research() {
        assert_eq!(ai_model_estimate_mb("tiny.en", "whisper"), 1500);
        assert_eq!(ai_model_estimate_mb("small.en", "whisper"), 1500);
        assert_eq!(ai_model_estimate_mb("u2net", "rembg"), 1500);
        assert_eq!(ai_model_estimate_mb("isnet-general-use", "rembg"), 1500);
        assert_eq!(ai_model_estimate_mb("selfie", "mediapipe"), 100);
        // CorridorKey estimate is host RAM; its ~6 GB VRAM is gated
        // by Part A's GPU check, not the memory budget.
        assert_eq!(ai_model_estimate_mb("v2.0", "corridorkey"), 2000);
        assert_eq!(ai_model_estimate_mb("unknown-model", "whisper"), 1000);
    }

    #[test]
    fn ai_budget_predicate_reuse_and_refusal() {
        // Empty budget: one 1500 MiB model fits in 1536.
        assert!(ai_budget_allows(0, 1500, false, 1536));
        // A second DISTINCT model does not fit next to the first.
        assert!(!ai_budget_allows(1500, 1500, false, 1536));
        // ...but a second job for the SAME model reuses the loaded
        // session, so it adds no memory and is allowed.
        assert!(ai_budget_allows(1500, 1500, true, 1536));
    }

    #[test]
    fn ai_jobs_enforce_concurrency_and_cancel() {
        // Race first: 8 threads calling ai_start_job at once. The
        // reserve (check + refcount + spawn) is one critical
        // section, so exactly one may start — the old split-lock
        // code let two through. The winner is cancelled and its
        // model session released before the sequential part runs.
        let winner: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let barrier = Arc::new(std::sync::Barrier::new(8));
        std::thread::scope(|s| {
            for _ in 0..8 {
                let b = barrier.clone();
                let w = winner.clone();
                s.spawn(move || {
                    b.wait();
                    if let Ok(id) = ai_start_job(
                        "tiny.en".to_string(),
                        "whisper".to_string(),
                        "sleep".to_string(),
                        vec!["30".to_string()],
                    ) {
                        *w.lock().unwrap() = Some(id);
                    }
                });
            }
        });
        let won = winner.lock().unwrap().clone().expect("one racer must win");
        assert_eq!(ai_status().running_jobs, 1, "exactly one racer may be running");
        assert!(cancel_job(won.clone()).unwrap());
        for _ in 0..30 {
            if ai_status().used_mb == 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(ai_status().used_mb, 0, "model session must be released after race cancel");
        // Dummy sidecar: `sleep 30`. Start one (max concurrent is 1
        // by default), a second must be refused, cancel kills it and
        // the model session is released.
        let id = ai_start_job(
            "tiny.en".to_string(),
            "whisper".to_string(),
            "sleep".to_string(),
            vec!["30".to_string()],
        )
        .expect("first AI job should start");
        std::thread::sleep(Duration::from_millis(300));
        let st = ai_status();
        assert_eq!(st.running_jobs, 1);
        assert_eq!(st.used_mb, 1500);
        let second = ai_start_job(
            "base.en".to_string(),
            "whisper".to_string(),
            "sleep".to_string(),
            vec!["30".to_string()],
        );
        assert!(second.is_err(), "second concurrent AI job must be refused");
        assert!(cancel_job(id.clone()).unwrap());
        // Give the worker thread a moment to reap + release.
        for _ in 0..20 {
            if job_status(id.clone()).map(|s| s.status) == Some("cancelled".to_string()) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(
            job_status(id).map(|s| s.status),
            Some("cancelled".to_string())
        );
        let st2 = ai_status();
        assert_eq!(st2.running_jobs, 0);
        assert_eq!(st2.used_mb, 0, "model session must be released after cancel");
    }

    #[test]
    fn preview_frame_extracts_and_caches() {
        let media = bundled_media_dir();
        let clip = media.join("clips").join("clip1.mp4");
        let path = clip.to_string_lossy().to_string();
        let f1 = preview_frame_blocking(path.clone(), 1.0, 320).expect("frame extract");
        assert!(f1.data_url.starts_with("data:image/jpeg;base64,/9j/"));
        assert!(!f1.cached, "first extract is a cache miss");
        let f2 = preview_frame_blocking(path.clone(), 1.0, 320).expect("cached frame");
        assert!(f2.cached, "second extract must hit the LRU cache");
        assert_eq!(f1.data_url, f2.data_url);
        assert!(f2.cache.hits >= 1);
    }

    #[test]
    fn overlay_proxy_generation_on_synthetic_1080p() {
        // Build a 1 s 1080p clip, generate its 720p proxy, verify
        // size + freshness logic. (The real fire overlay is 60 s
        // and is generated in the background at startup instead.)
        let dir = std::env::temp_dir().join("kiru-perf-test-overlay");
        let _ = std::fs::create_dir_all(&dir);
        let src = dir.join("ov1080.mp4");
        let status = Command::new(ffmpeg_bin())
            .args([
                "-y", "-v", "error",
                "-f", "lavfi", "-i", "color=c=red:s=1920x1080:r=30:d=1",
                "-c:v", "libx264", "-preset", "veryfast",
                &src.to_string_lossy(),
            ])
            .status()
            .unwrap();
        assert!(status.success());
        let cache_dir = dir.join("cache");
        let out = generate_overlay_proxy(&src, "testov", &cache_dir).expect("proxy gen");
        assert!(out.exists());
        let info = probe_clip_blocking(out.to_string_lossy().to_string()).unwrap();
        assert_eq!((info.width, info.height), (1280, 720));
        assert!(overlay_proxy_fresh(&src, &out));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn overlay_proxy_trim_caps_long_sources_at_10s() {
        // The export loops overlays, so a 10 s pre-scale covers any
        // clip; fire is 60 s and must be capped (measured: full 60 s
        // costs ~240 s at threads=1, 10 s costs ~40 s).
        assert_eq!(
            overlay_proxy_trim_args(60.0),
            vec!["-t".to_string(), "10".to_string()]
        );
        assert_eq!(overlay_proxy_trim_args(10.0), Vec::<String>::new());
        assert_eq!(overlay_proxy_trim_args(2.0), Vec::<String>::new());
    }

    #[test]
    fn managed_job_drains_verbose_child_and_times_out() {
        // A child printing ~500 KB to stdout used to wedge forever:
        // the 64 KB pipe filled, the child blocked writing, and the
        // worker only reaped the pipes after exit. Drained
        // concurrently, it must finish "done".
        let mut cmd = std::process::Command::new("sh");
        cmd.args([
            "-c",
            "i=0; while [ $i -lt 5000 ]; do echo 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'; i=$((i+1)); done",
        ]);
        let id = spawn_managed_job("test-verbose", "verbose test", cmd, None, 0, None, None)
            .expect("verbose job should spawn");
        let mut status = String::new();
        for _ in 0..100 {
            if let Some(s) = job_status(id.clone()) {
                status = s.status.clone();
                if status != "running" {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(status, "done", "verbose child must finish instead of wedging on a full pipe");
        // A job past its timeout is killed and ends "error", not
        // "running" forever.
        let mut cmd2 = std::process::Command::new("sleep");
        cmd2.arg("30");
        let id2 = spawn_managed_job(
            "test-timeout",
            "timeout test",
            cmd2,
            None,
            0,
            Some(Duration::from_secs(1)),
            None,
        )
        .expect("timeout job should spawn");
        let mut st2 = String::new();
        let mut err2 = String::new();
        for _ in 0..100 {
            if let Some(s) = job_status(id2.clone()) {
                st2 = s.status.clone();
                err2 = s.error.clone().unwrap_or_default();
                if st2 != "running" {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(st2, "error", "timed-out job must end in error, got {st2}");
        assert!(err2.contains("timed out"), "timeout error must say so, got {err2}");
    }

    #[test]
    fn rembg_prune_keeps_newest_and_caps_bytes() {
        // 5 job dirs, 100 bytes each: keep=3 must delete exactly 2
        // (which 2 does not matter — mtimes may tie), and a 250-byte
        // cap must leave at most 250 bytes behind.
        let base = std::env::temp_dir().join("kiru-perf-test-rembg-prune");
        let _ = std::fs::remove_dir_all(&base);
        for i in 0..5 {
            let d = base.join(format!("job{i}"));
            std::fs::create_dir_all(&d).unwrap();
            std::fs::write(d.join("mask.mp4"), vec![0u8; 100]).unwrap();
        }
        let (deleted, freed) = prune_rembg_dirs(&base, 3, 1_000_000);
        assert_eq!(deleted, 2, "keep=3 of 5 dirs must delete 2");
        assert_eq!(freed, 200, "two 100-byte dirs freed");
        let remaining = std::fs::read_dir(&base).unwrap().count();
        assert_eq!(remaining, 3);
        let (deleted2, _) = prune_rembg_dirs(&base, 3, 250);
        assert_eq!(deleted2, 1, "250-byte cap on 300 bytes must delete 1 more");
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Round 6 prune safety: symlinked children are never
    /// followed, counted, or deleted; only direct non-symlink
    /// children of the cache dir are touched.
    #[test]
    fn r6_prune_symlink_safety() {
        let base = std::env::temp_dir().join(format!(
            "kiru-perf-r6-prune-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let outside = base.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("keep.bin"), vec![0u8; 500]).unwrap();

        // rembg: one real job dir (100 bytes + a symlinked file
        // pointing outside) and one symlinked job dir.
        let rembg = base.join("rembg");
        let job = rembg.join("job1");
        std::fs::create_dir_all(&job).unwrap();
        std::fs::write(job.join("mask.mp4"), vec![0u8; 100]).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("keep.bin"), job.join("link.bin")).unwrap();
            std::os::unix::fs::symlink(&outside, rembg.join("linkjob")).unwrap();
        }
        assert_eq!(dir_bytes(&job), 100, "symlinked file counted in dir_bytes");
        assert_eq!(dir_bytes(&rembg.join("linkjob")), 0, "symlinked dir counted");
        let (deleted, freed) = prune_rembg_dirs(&rembg, 0, 0);
        assert_eq!((deleted, freed), (1, 100), "prune must delete only the real dir");
        assert!(outside.join("keep.bin").exists(), "symlink target deleted");
        #[cfg(unix)]
        assert!(
            std::fs::symlink_metadata(rembg.join("linkjob")).is_ok(),
            "symlinked job dir removed"
        );
        // delete_rembg_outputs_in: same rule.
        let job2 = rembg.join("job2");
        std::fs::create_dir_all(&job2).unwrap();
        std::fs::write(job2.join("mask.mp4"), vec![0u8; 50]).unwrap();
        let (deleted, freed) = delete_rembg_outputs_in(&rembg);
        assert_eq!((deleted, freed), (1, 50));
        assert!(outside.join("keep.bin").exists());

        // proxies: real mp4 deleted; symlinked mp4, non-mp4, and
        // a directory named *.mp4 all kept.
        let proxies = base.join("proxies");
        std::fs::create_dir_all(proxies.join("dir.mp4")).unwrap();
        std::fs::write(proxies.join("real-480p.mp4"), vec![0u8; 200]).unwrap();
        std::fs::write(proxies.join("notes.txt"), b"x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("keep.bin"), proxies.join("link-480p.mp4"))
            .unwrap();
        let (deleted, freed) = delete_proxies_in(&proxies);
        assert_eq!((deleted, freed), (1, 200));
        assert!(outside.join("keep.bin").exists(), "symlinked proxy target deleted");
        assert!(proxies.join("notes.txt").exists());
        assert!(proxies.join("dir.mp4").is_dir());
        #[cfg(unix)]
        assert!(std::fs::symlink_metadata(proxies.join("link-480p.mp4")).is_ok());

        // A symlinked base dir redirects nothing.
        #[cfg(unix)]
        {
            let link_base = base.join("rembg-link");
            std::os::unix::fs::symlink(&rembg, &link_base).unwrap();
            let job3 = rembg.join("job3");
            std::fs::create_dir_all(&job3).unwrap();
            assert_eq!(prune_rembg_dirs(&link_base, 0, 0), (0, 0));
            assert_eq!(delete_rembg_outputs_in(&link_base), (0, 0));
            assert!(job3.exists(), "symlinked base deleted real job dir");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn base64_roundtrip_spot_check() {
        // Spot-check the hand-rolled encoder against known vectors.
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(&[0xFF, 0xD8, 0xFF]), "/9j/");
    }
    #[test]
    fn r7_frame_key_identity_and_preview_allowlist() {
        let dir = std::env::temp_dir().join(format!(
            "kiru-r7-preview-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("clip.mp4");
        std::fs::write(&src, b"1234").unwrap();
        let path = src.to_string_lossy().to_string();
        let k1 = frame_cache_key(&path, 1.0, 320);
        std::fs::write(&src, b"12345678").unwrap();
        let k2 = frame_cache_key(&path, 1.0, 320);
        assert_ne!(k1, k2, "frame key must change when file identity changes");
        // Allowlist: an unregistered file outside the allowed
        // dirs is refused; a file under proxies/ is allowed.
        let cache_dir = dir.join("cache");
        assert!(
            !preview_path_allowed(&src, &cache_dir),
            "outside unregistered path must be rejected"
        );
        let proxy = proxies_dir_for(&cache_dir).join("x-480p.mp4");
        std::fs::create_dir_all(proxy.parent().unwrap()).unwrap();
        std::fs::write(&proxy, b"x").unwrap();
        assert!(preview_path_allowed(&proxy, &cache_dir), "proxy path must be allowed");
        let rembg = rembg_dir_for(&cache_dir).join("job").join("mask.mp4");
        std::fs::create_dir_all(rembg.parent().unwrap()).unwrap();
        std::fs::write(&rembg, b"x").unwrap();
        assert!(preview_path_allowed(&rembg, &cache_dir), "ai-rembg path must be allowed");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn r7_dedup_coordination() {
        // 8 concurrent callers, one key: produce runs once, all
        // callers get the same value, exactly one is the leader.
        let map: Arc<InflightMap<Vec<u8>>> = Arc::new(Mutex::new(HashMap::new()));
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let barrier = Arc::new(std::sync::Barrier::new(8));
        let results: Vec<(Vec<u8>, bool)> = std::thread::scope(|scope| {
            let handles: Vec<_> = (0..8)
                .map(|_| {
                    let map = map.clone();
                    let calls = calls.clone();
                    let barrier = barrier.clone();
                    scope.spawn(move || {
                        barrier.wait();
                        deduped(&map, "k", move || {
                            calls.fetch_add(1, Ordering::SeqCst);
                            std::thread::sleep(Duration::from_millis(50));
                            Ok(vec![7u8, 8, 9])
                        })
                        .expect("deduped produce")
                    })
                })
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        assert_eq!(calls.load(Ordering::SeqCst), 1, "produce must run exactly once");
        assert_eq!(results.iter().filter(|(_, leader)| *leader).count(), 1);
        assert!(results.iter().all(|(v, _)| *v == vec![7u8, 8, 9]));
        // Leader failure clears the entry: the next caller retries
        // as a fresh leader instead of seeing the stale error.
        let map2: InflightMap<Vec<u8>> = Mutex::new(HashMap::new());
        let first: Result<(Vec<u8>, bool), String> =
            deduped(&map2, "k", || Err("boom".to_string()));
        assert_eq!(first.unwrap_err(), "boom");
        let second = deduped(&map2, "k", || Ok(vec![1u8])).expect("retry after failure");
        assert_eq!(second, (vec![1u8], true));
    }

    #[test]
    fn r7_overlay_proxy_v2_and_noop_predicate() {
        let dir = std::env::temp_dir().join("kiru-r7-overlay-name");
        assert!(
            overlay_proxy_file("fire", &dir)
                .to_string_lossy()
                .ends_with("fire-720p-v2.mp4"),
            "overlay proxy filename must be versioned"
        );
        let mut info = ClipInfo {
            path: "x".to_string(),
            duration: 10.0,
            fps: 30.0,
            width: 1280,
            height: 720,
            has_audio: false,
            sample_aspect_ratio: "1:1".to_string(),
        };
        assert!(overlay_chain_is_noop(&info));
        info.fps = 25.0;
        assert!(!overlay_chain_is_noop(&info), "25fps still needs fps=30");
        info.fps = 30.0;
        info.sample_aspect_ratio = "4:3".to_string();
        assert!(!overlay_chain_is_noop(&info), "non-1 SAR still needs setsar");
        info.sample_aspect_ratio = String::new();
        assert!(!overlay_chain_is_noop(&info), "unknown SAR must not skip");
        info.sample_aspect_ratio = "1:1".to_string();
        info.width = 1920;
        assert!(!overlay_chain_is_noop(&info), "1080p still needs scale");
    }

    #[test]
    fn r7_prune_via_canonical_base_ancestor_symlink() {
        // Ancestor symlinks are followed by design (canonical
        // base); the child entry is what is guarded. Deleting
        // through a symlinked ancestor must still work and must
        // not touch a symlinked child.
        let base = std::env::temp_dir().join(format!(
            "kiru-r7-prune-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let real = base.join("real");
        let proxies = real.join("proxies");
        std::fs::create_dir_all(&proxies).unwrap();
        std::fs::write(proxies.join("a-480p.mp4"), vec![0u8; 10]).unwrap();
        let outside = base.join("outside.mp4");
        std::fs::write(&outside, vec![0u8; 10]).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, proxies.join("link-480p.mp4")).unwrap();
            std::os::unix::fs::symlink(&real, base.join("link")).unwrap();
            let (deleted, freed) = delete_proxies_in(&base.join("link").join("proxies"));
            assert_eq!((deleted, freed), (1, 10));
            assert!(outside.exists(), "symlinked child target deleted");
            assert!(
                std::fs::symlink_metadata(proxies.join("link-480p.mp4")).is_ok(),
                "symlinked child removed"
            );
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn r7_atomic_proxy_publication_and_claims() {
        // Temp+rename publication: the final path must not exist
        // (readiness = existence / freshness on the final path)
        // while generation is still writing its temp file, and
        // publishing must swap the complete file in atomically,
        // including over a previous complete file (overlay regen).
        let dir = std::env::temp_dir().join(format!(
            "kiru-r7-atomic-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let final_path = dir.join("abc-480p.mp4");
        let temp1 = unique_temp_path(&final_path);
        let temp2 = unique_temp_path(&final_path);
        assert_ne!(temp1, temp2, "temp paths must be unique");
        assert_eq!(temp1.parent(), Some(dir.as_path()), "temp must sit beside final");
        assert!(
            temp1.to_string_lossy().ends_with(".part"),
            "temp must not match *.mp4 listings: {temp1:?}"
        );
        std::fs::write(&temp1, b"partial").unwrap();
        assert!(!final_path.exists(), "partial temp must not read as ready");
        publish_temp_file(&temp1, &final_path).unwrap();
        assert_eq!(std::fs::read(&final_path).unwrap(), b"partial");
        assert!(!temp1.exists(), "publish must move the temp away");
        std::fs::write(&temp2, b"complete-v2").unwrap();
        publish_temp_file(&temp2, &final_path).unwrap();
        assert_eq!(std::fs::read(&final_path).unwrap(), b"complete-v2");

        // Stale temp sweep: fresh temps survive an hour window,
        // everything .part goes at zero max-age, real proxies stay.
        std::fs::write(dir.join(".x.mp4.tmp-1.part"), b"stale").unwrap();
        assert_eq!(cleanup_stale_temp_files(&dir, Duration::from_secs(3600)), 0);
        std::thread::sleep(Duration::from_millis(2));
        assert_eq!(cleanup_stale_temp_files(&dir, Duration::ZERO), 1);
        assert!(final_path.exists(), "sweep must not delete published proxies");

        // Claim dedup: one leader per target, followers see the
        // leader's job id once set, release frees the target.
        let claims: GenerationClaims = Mutex::new(HashMap::new());
        assert!(matches!(
            claim_generation(&claims, "k"),
            GenerationClaim::Leader
        ));
        assert!(matches!(
            claim_generation(&claims, "k"),
            GenerationClaim::Follower(None)
        ));
        set_generation_job(&claims, "k", "proxy-1");
        match claim_generation(&claims, "k") {
            GenerationClaim::Follower(Some(id)) => assert_eq!(id, "proxy-1"),
            _ => panic!("follower must reuse the leader job id"),
        }
        assert!(matches!(
            claim_generation(&claims, "other"),
            GenerationClaim::Leader
        ));
        release_generation(&claims, "k");
        assert!(matches!(
            claim_generation(&claims, "k"),
            GenerationClaim::Leader
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }


    #[test]
    fn r9_proxy_follower_waits_for_leader_job_id() {
        // Follower arriving in the null window must resolve the
        // leader's id once published, not return None instantly.
        let claims: std::sync::Arc<GenerationClaims> =
            std::sync::Arc::new(Mutex::new(HashMap::new()));
        assert!(matches!(
            claim_generation(&claims, "k"),
            GenerationClaim::Leader
        ));
        let claims2 = claims.clone();
        let setter = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            set_generation_job(&claims2, "k", "proxy-42");
        });
        let id = wait_for_generation_job(&claims, "k", Duration::from_secs(2));
        setter.join().unwrap();
        assert_eq!(id.as_deref(), Some("proxy-42"));
        // Claim released with no id -> None promptly (leader failed).
        release_generation(&claims, "k");
        assert_eq!(
            wait_for_generation_job(&claims, "k", Duration::from_secs(2)),
            None
        );
    }

    #[test]
    fn r9_spawn_failure_leaves_no_running_job() {
        // A program that does not exist: spawn fails, and no
        // forever-"running" record may remain (it wedged AI jobs).
        let cmd = std::process::Command::new("/nonexistent/kiru-no-such-program");
        let r = spawn_managed_job("r9test", "r9 spawn fail", cmd, None, 0, None, None);
        assert!(r.is_err());
        let map = lock_jobs_map(jobs_map());
        assert!(
            !map.values().any(|rec| rec.status.kind == "r9test"),
            "spawn failure must not leave a job record"
        );
    }
}
