//! The image stays in local browser memory. Only the validated mask leaves it.
#![no_std]
#[path = "../crates/erp-server/src/office_signing/ink.rs"]
mod ink;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

static mut RGBA: [u8; ink::PIXELS * 4] = [0; ink::PIXELS * 4];
static mut MASK: [u8; ink::PIXELS] = [0; ink::PIXELS];

#[no_mangle]
pub extern "C" fn frame() -> *mut u8 {
    (&raw mut RGBA).cast()
}
#[no_mangle]
pub extern "C" fn mask() -> *mut u8 {
    (&raw mut MASK).cast()
}
#[no_mangle]
pub extern "C" fn extract(photo: i32) -> i32 {
    // SAFETY: fixed, disjoint arrays in a single-threaded wasm instance with no
    // callbacks. No borrow survives the synchronous call.
    let (pixels, coverage) = unsafe { (&mut *(&raw mut RGBA), &mut *(&raw mut MASK)) };
    i32::from(ink::extract(pixels, coverage, photo != 0))
}
