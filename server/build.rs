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

fn main() {
    let dist = Path::new("../dist");
    if dist.exists() {
        visit(dist);
    } else {
        println!("cargo:rerun-if-changed=../dist");
    }
}