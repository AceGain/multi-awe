fn main() {
    // The standalone CLI must also run on Windows without the VC++ redistributable.
    static_vcruntime::metabuild();
}
