#[cfg(feature = "preview")]
mod badge;
#[cfg(feature = "preview")]
mod control;
#[cfg(not(feature = "preview"))]
mod d0;
#[cfg(feature = "preview")]
mod instance;
#[cfg(feature = "preview")]
mod picker;
#[cfg(feature = "preview")]
mod shell;

fn main() {
    #[cfg(not(feature = "preview"))]
    d0::run();
    #[cfg(feature = "preview")]
    shell::run().expect("koi Runner startup failed");
}
