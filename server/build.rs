use std::fs;
use std::path::Path;

fn visit(path: &Path) {
    println!("cargo:rerun-if-changed={}", path.display());
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                visit(&p);
            } else {
                println!("cargo:rerun-if-changed={}", p.display());
            }
        }
    }
}

fn embed_windows_icon() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let icon = Path::new("assets/icon.ico");
    if !icon.exists() {
        println!("cargo:warning=assets/icon.ico not found; skipping Windows icon");
        return;
    }
    println!("cargo:rerun-if-changed={}", icon.display());

    let mut res = winresource::WindowsResource::new();
    res.set_icon("assets/icon.ico");
    res.set("ProductName", "Sonic Orbit");
    res.set("FileDescription", "Sonic Orbit - 3D Audio Field Visualizer");
    res.set("OriginalFilename", "sonic-orbit.exe");
    res.set("LegalCopyright", "MIT License");
    res.compile().expect("failed to compile Windows resources");
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");

    let dist = Path::new("../dist");
    if dist.exists() {
        visit(dist);
    } else {
        println!("cargo:rerun-if-changed=../dist");
    }

    embed_windows_icon();
}