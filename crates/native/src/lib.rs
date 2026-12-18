//! Native API for engine hosts. Only this boundary touches foreign memory.
#![deny(unsafe_op_in_unsafe_fn)]

mod frame;
mod session;

use plotema_runtime::MAX_BYTES;
use std::panic::{AssertUnwindSafe, catch_unwind};

#[derive(Default)]
pub struct Handle {
    session: session::Session,
    reply: Vec<u8>,
    failed: bool,
}

#[unsafe(no_mangle)]
pub extern "C" fn plotema_abi() -> u32 {
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn plotema_create() -> *mut Handle {
    Box::into_raw(Box::default())
}

/// # Safety
/// Pass a live, exclusively owned handle exactly once, or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn plotema_destroy(handle: *mut Handle) {
    if !handle.is_null() {
        // SAFETY: the caller transfers the Box allocated by plotema_create.
        unsafe { drop(Box::from_raw(handle)) }
    }
}

/// # Safety
/// The caller owns a live handle exclusively for this call. The input points to
/// size readable bytes (null is permitted at size zero). out_len is writable.
/// Neither range may overlap the handle, its last reply or the other range.
/// The result is borrowed until the next call or destruction. Never free it.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn plotema_call(
    handle: *mut Handle,
    command: u32,
    input: *const u8,
    size: u32,
    out_len: *mut u32,
) -> *const u8 {
    if out_len.is_null() {
        return std::ptr::null();
    }
    // SAFETY: out_len has been checked and the caller provides writable storage.
    unsafe { *out_len = 0 };
    if handle.is_null() || size as usize > MAX_BYTES || (input.is_null() && size != 0) {
        return std::ptr::null();
    }
    // SAFETY: the handle is exclusive and the range has the required lifetime.
    let handle = unsafe { &mut *handle };
    if handle.failed {
        return std::ptr::null();
    }
    let data = if size == 0 {
        &[]
    } else {
        // SAFETY: non-null for a positive length and bounded to MAX_BYTES.
        unsafe { std::slice::from_raw_parts(input, size as usize) }
    };
    let Ok(bytes) = catch_unwind(AssertUnwindSafe(|| handle.session.request(command, data))) else {
        handle.failed = true;
        return std::ptr::null();
    };
    let Ok(length) = u32::try_from(bytes.len()) else {
        handle.failed = true;
        return std::ptr::null();
    };
    handle.reply = bytes;
    // SAFETY: out_len is independent of the handle and input.
    unsafe { *out_len = length };
    handle.reply.as_ptr()
}

#[cfg(test)]
mod tests;
