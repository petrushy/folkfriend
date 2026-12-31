//! C interface for the native iOS recognizer. Each handle belongs to one
//! serial analysis queue. Audio and JSON inputs are borrowed for the call.
use crate::{ff_config, index::TuneIndex, FolkFriend};
use std::convert::TryInto;
use std::ffi::CString;
use std::os::raw::c_char;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::{ptr, slice};

#[no_mangle]
pub unsafe extern "C" fn ff_detector_create(json: *const u8, len: usize) -> *mut FolkFriend {
    if json.is_null() || len == 0 || len > isize::MAX as usize {
        return ptr::null_mut();
    }
    catch_unwind(|| {
        let index: TuneIndex = serde_json::from_slice(slice::from_raw_parts(json, len)).ok()?;
        if index.settings.is_empty() || index.aliases.is_empty() {
            return None;
        }
        let mut detector = FolkFriend::new();
        detector.query_engine.use_tune_index(index);
        Some(Box::into_raw(Box::new(detector)))
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}

#[no_mangle]
pub unsafe extern "C" fn ff_detector_query(
    detector: *mut FolkFriend,
    samples: *const f32,
    len: usize,
    rate: u32,
) -> *mut c_char {
    if detector.is_null()
        || samples.is_null()
        || len < ff_config::SPEC_WINDOW_SIZE
        || len > rate as usize * 10
    {
        return ptr::null_mut();
    }
    let detector = &mut *detector;
    let result = catch_unwind(AssertUnwindSafe(|| {
        detector.set_sample_rate(rate).ok()?;
        let pcm = slice::from_raw_parts(samples, len);
        if !pcm.iter().all(|sample| sample.is_finite()) {
            return None;
        }
        for window in pcm.chunks_exact(ff_config::SPEC_WINDOW_SIZE) {
            detector.feed_single_pcm_window(window.try_into().ok()?);
        }
        let contour = detector.transcribe_pcm_buffer().unwrap_or_default();
        let mut results = if contour.is_empty() {
            Vec::new()
        } else {
            detector.run_transcription_query(&contour).ok()?
        };
        results.truncate(20);
        let response = serde_json::json!({"contour": contour, "results": results});
        Some(CString::new(response.to_string()).ok()?.into_raw())
    }));
    detector.flush_pcm_buffer();
    result.ok().flatten().unwrap_or(ptr::null_mut())
}

#[no_mangle]
pub unsafe extern "C" fn ff_detector_destroy(detector: *mut FolkFriend) {
    if !detector.is_null() {
        drop(Box::from_raw(detector));
    }
}

#[no_mangle]
pub unsafe extern "C" fn ff_detector_free_result(result: *mut c_char) {
    if !result.is_null() {
        drop(CString::from_raw(result));
    }
}
