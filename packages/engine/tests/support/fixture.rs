use multi_awe_engine::platform::windows::paths;

/// Windows may give TEMP an 8.3 alias. Use the long parent name for fixtures
/// whose paths are compared with persisted paths or process command lines.
pub fn tempdir() -> tempfile::TempDir {
    let parent = paths::real(&std::env::temp_dir()).unwrap();
    tempfile::tempdir_in(parent).unwrap()
}
