// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//! C ABI export for batch cosine top-k over a flat row-major f32 matrix.
//!
//! ABI contract (keep in sync with `packages/core/src/native/loader.ts`):
//! - `ll_cosine_topk(query, query_len, matrix, rows, dims, min_score,
//!   out_idx, out_scores, out_cap) -> i32`
//! - `query` points to `query_len` f32 values; `matrix` points to a
//!   row-major `rows * dims` f32 buffer; `out_idx` and `out_scores` point to
//!   caller buffers of `out_cap` entries each.
//! - Returns the number of rows written (`0..=min(rows, out_cap)`), or `-1`
//!   on bad args (`null` pointers, `dims == 0`, `query_len != dims`,
//!   `rows * dims` overflow, `rows` exceeding `i32::MAX`).
//! - Rows with score `< min_score` (or NaN score) are skipped. Results are
//!   ordered by score descending; deterministic ties prefer the earlier row
//!   index (the TS caller supplies rows in chunk-id order, so this preserves
//!   its chunk-id tie break).
//!
//! Safety model: all buffers are caller-allocated, validated before use, and
//! never reallocated — no allocation crosses the FFI boundary. The export is
//! non-panicking.

/// True when `(score_a, idx_a)` ranks ahead of `(score_b, idx_b)`.
fn better(score_a: f32, idx_a: i32, score_b: f32, idx_b: i32) -> bool {
  match score_a.partial_cmp(&score_b) {
    Some(std::cmp::Ordering::Greater) => true,
    Some(std::cmp::Ordering::Less) => false,
    // Equal scores (and the unreachable NaN case): earlier row wins.
    _ => idx_a < idx_b,
  }
}

/// Restore the min-heap (worst entry at index 0) after an insert/replacement.
fn sift_up(scores: &mut [f32], idxs: &mut [i32], mut i: usize) {
  while i > 0 {
    let parent = (i - 1) / 2;
    // The parent must never rank ahead of the child — swap the better one down.
    if better(scores[parent], idxs[parent], scores[i], idxs[i]) {
      scores.swap(i, parent);
      idxs.swap(i, parent);
      i = parent;
    } else {
      break;
    }
  }
}

/// Restore the min-heap (worst entry at index 0) after the root changed.
fn sift_down(scores: &mut [f32], idxs: &mut [i32], start: usize, len: usize) {
  let mut i = start;
  loop {
    let left = 2 * i + 1;
    if left >= len {
      break;
    }
    let right = left + 1;
    let worst = if right < len && better(scores[left], idxs[left], scores[right], idxs[right]) {
      right
    } else {
      left
    };
    if better(scores[i], idxs[i], scores[worst], idxs[worst]) {
      scores.swap(i, worst);
      idxs.swap(i, worst);
      i = worst;
    } else {
      break;
    }
  }
}

/// Order the heap in place by score descending (ties: earlier index first).
fn heapsort_desc(scores: &mut [f32], idxs: &mut [i32], len: usize) {
  let mut end = len;
  while end > 1 {
    end -= 1;
    scores.swap(0, end);
    idxs.swap(0, end);
    sift_down(&mut scores[..end], &mut idxs[..end], 0, end);
  }
}

/// Fill `out_scores`/`out_idx` with the top `min(rows, out_scores.len())`
/// rows scoring at or above `min_score`, ordered by score descending.
fn fill_topk(
  query: &[f32],
  matrix: &[f32],
  rows: usize,
  dims: usize,
  min_score: f32,
  out_scores: &mut [f32],
  out_idx: &mut [i32],
) -> usize {
  let cap = out_scores.len();
  let mut count = 0usize;
  for row in 0..rows {
    let Ok(index) = i32::try_from(row) else {
      return count;
    };
    let base = row * dims;
    let row_slice = &matrix[base..base + dims];
    let mut score = 0.0f32;
    for (q, v) in query.iter().zip(row_slice.iter()) {
      score += *q * *v;
    }
    match score.partial_cmp(&min_score) {
      Some(std::cmp::Ordering::Greater | std::cmp::Ordering::Equal) => {}
      // Below the floor, or NaN score/floor.
      _ => continue,
    }
    if count < cap {
      out_scores[count] = score;
      out_idx[count] = index;
      count += 1;
      sift_up(out_scores, out_idx, count - 1);
    } else if better(score, index, out_scores[0], out_idx[0]) {
      out_scores[0] = score;
      out_idx[0] = index;
      sift_down(out_scores, out_idx, 0, cap);
    }
  }
  heapsort_desc(out_scores, out_idx, count);
  count
}

/// Batch cosine top-k over a flat row-major f32 matrix.
///
/// # Safety
///
/// - `query` must point to `query_len` readable `f32` values.
/// - `matrix` must point to `rows * dims` readable `f32` values.
/// - `out_idx` must point to `out_cap` writable `i32` values.
/// - `out_scores` must point to `out_cap` writable `f32` values.
///
/// Returns the number of rows written (`>= 0`), or `-1` on bad args.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn ll_cosine_topk(
  query: *const f32,
  query_len: usize,
  matrix: *const f32,
  rows: usize,
  dims: usize,
  min_score: f32,
  out_idx: *mut i32,
  out_scores: *mut f32,
  out_cap: usize,
) -> i32 {
  if query.is_null() || dims == 0 || query_len != dims {
    return -1;
  }
  let Some(total) = rows.checked_mul(dims) else {
    return -1;
  };
  if rows == 0 || out_cap == 0 {
    return 0;
  }
  if matrix.is_null() {
    return -1;
  }
  if i32::try_from(rows).is_err() {
    return -1;
  }
  let cap = rows.min(out_cap);
  if out_idx.is_null() || out_scores.is_null() {
    return -1;
  }

  // SAFETY: all pointers are non-null and lengths validated above; the caller
  // contract guarantees the buffers stay valid for the duration of the call.
  let query_slice = unsafe { std::slice::from_raw_parts(query, dims) };
  let matrix_slice = unsafe { std::slice::from_raw_parts(matrix, total) };
  let out_scores_slice = unsafe { std::slice::from_raw_parts_mut(out_scores, cap) };
  let out_idx_slice = unsafe { std::slice::from_raw_parts_mut(out_idx, cap) };
  let written = fill_topk(
    query_slice,
    matrix_slice,
    rows,
    dims,
    min_score,
    out_scores_slice,
    out_idx_slice,
  );
  i32::try_from(written).unwrap_or(-1)
}

#[cfg(test)]
mod tests {
  use super::*;

  fn call(
    query: &[f32],
    matrix: &[f32],
    rows: usize,
    dims: usize,
    min_score: f32,
    out_cap: usize,
  ) -> (i32, Vec<i32>, Vec<f32>) {
    let mut idx = vec![0i32; out_cap];
    let mut scores = vec![0.0f32; out_cap];
    let status = unsafe {
      ll_cosine_topk(
        query.as_ptr(),
        query.len(),
        matrix.as_ptr(),
        rows,
        dims,
        min_score,
        idx.as_mut_ptr(),
        scores.as_mut_ptr(),
        out_cap,
      )
    };
    (status, idx, scores)
  }

  #[test]
  fn ranks_rows_by_descending_score() {
    let query = [1.0f32, 0.0];
    let matrix = [0.2f32, 5.0, 0.9, -1.0, 0.5, 0.5];
    let (count, idx, scores) = call(&query, &matrix, 3, 2, f32::NEG_INFINITY, 3);
    assert_eq!(count, 3);
    assert_eq!(idx, vec![1, 2, 0]);
    assert_eq!(scores, vec![0.9, 0.5, 0.2]);
  }

  #[test]
  fn caps_output_at_out_cap() {
    let query = [1.0f32, 0.0];
    let matrix = [0.2f32, 5.0, 0.9, -1.0, 0.5, 0.5];
    let (count, idx, scores) = call(&query, &matrix, 3, 2, f32::NEG_INFINITY, 2);
    assert_eq!(count, 2);
    assert_eq!(idx, vec![1, 2]);
    assert_eq!(scores, vec![0.9, 0.5]);
  }

  #[test]
  fn applies_min_score_floor() {
    let query = [1.0f32, 0.0];
    let matrix = [0.2f32, 5.0, 0.9, -1.0, 0.5, 0.5];
    let (count, idx, scores) = call(&query, &matrix, 3, 2, 0.5, 3);
    assert_eq!(count, 2);
    assert_eq!(&idx[..2], &[1, 2]);
    assert_eq!(&scores[..2], &[0.9, 0.5]);
  }

  #[test]
  fn ties_prefer_earlier_row_index() {
    let query = [1.0f32, 0.0];
    let matrix = [0.5f32, 0.0, 0.5, 0.0, 0.5, 0.0];
    let (count, idx, scores) = call(&query, &matrix, 3, 2, f32::NEG_INFINITY, 2);
    assert_eq!(count, 2);
    assert_eq!(idx, vec![0, 1]);
    assert_eq!(scores, vec![0.5, 0.5]);
  }

  #[test]
  fn filters_nan_scores_and_nan_floor() {
    let query = [f32::NAN];
    let matrix = [1.0f32];
    let (count, _, _) = call(&query, &matrix, 1, 1, f32::NEG_INFINITY, 1);
    assert_eq!(count, 0);
    let query = [1.0f32];
    let matrix = [1.0f32];
    let (count, _, _) = call(&query, &matrix, 1, 1, f32::NAN, 1);
    assert_eq!(count, 0);
  }

  #[test]
  fn empty_rows_or_zero_cap_returns_zero() {
    let query = [1.0f32];
    let matrix = [1.0f32];
    let (count, _, _) = call(&query, &matrix, 0, 1, f32::NEG_INFINITY, 1);
    assert_eq!(count, 0);
    let (count, _, _) = call(&query, &matrix, 1, 1, f32::NEG_INFINITY, 0);
    assert_eq!(count, 0);
  }

  #[test]
  fn bad_args_rejected() {
    let query = [1.0f32];
    let matrix = [1.0f32];
    let mut idx = [0i32; 1];
    let mut scores = [0.0f32; 1];
    let status = unsafe {
      ll_cosine_topk(
        std::ptr::null(),
        1,
        matrix.as_ptr(),
        1,
        1,
        f32::NEG_INFINITY,
        idx.as_mut_ptr(),
        scores.as_mut_ptr(),
        1,
      )
    };
    assert_eq!(status, -1);

    let status = unsafe {
      ll_cosine_topk(
        query.as_ptr(),
        1,
        matrix.as_ptr(),
        1,
        0,
        f32::NEG_INFINITY,
        idx.as_mut_ptr(),
        scores.as_mut_ptr(),
        1,
      )
    };
    assert_eq!(status, -1);

    let status = unsafe {
      ll_cosine_topk(
        query.as_ptr(),
        2,
        matrix.as_ptr(),
        1,
        1,
        f32::NEG_INFINITY,
        idx.as_mut_ptr(),
        scores.as_mut_ptr(),
        1,
      )
    };
    assert_eq!(status, -1);

    let status = unsafe {
      ll_cosine_topk(
        query.as_ptr(),
        1,
        std::ptr::null(),
        1,
        1,
        f32::NEG_INFINITY,
        idx.as_mut_ptr(),
        scores.as_mut_ptr(),
        1,
      )
    };
    assert_eq!(status, -1);

    let status = unsafe {
      ll_cosine_topk(
        query.as_ptr(),
        1,
        matrix.as_ptr(),
        1,
        1,
        f32::NEG_INFINITY,
        std::ptr::null_mut(),
        scores.as_mut_ptr(),
        1,
      )
    };
    assert_eq!(status, -1);

    let status = unsafe {
      ll_cosine_topk(
        query.as_ptr(),
        1,
        matrix.as_ptr(),
        1,
        1,
        f32::NEG_INFINITY,
        idx.as_mut_ptr(),
        std::ptr::null_mut(),
        1,
      )
    };
    assert_eq!(status, -1);
  }

  #[test]
  fn dims_product_overflow_rejected() {
    let query = [1.0f32];
    let matrix = [1.0f32];
    let mut idx = [0i32; 1];
    let mut scores = [0.0f32; 1];
    let status = unsafe {
      ll_cosine_topk(
        query.as_ptr(),
        1,
        matrix.as_ptr(),
        usize::MAX,
        2,
        f32::NEG_INFINITY,
        idx.as_mut_ptr(),
        scores.as_mut_ptr(),
        1,
      )
    };
    assert_eq!(status, -1);
  }
}
