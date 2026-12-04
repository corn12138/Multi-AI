fn main() {
    println!(
        "cargo:rustc-env=MULTI_AI_TARGET={}",
        std::env::var("TARGET").unwrap()
    );
    tauri_build::build()
}
