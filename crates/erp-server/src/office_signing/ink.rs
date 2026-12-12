//! Fixed coverage mask shared by the local canvas adapter and PDF renderer.
pub const WIDTH: usize = 540;
pub const HEIGHT: usize = 180;
pub const PIXELS: usize = WIDTH * HEIGHT;
pub const COLOR: [u8; 3] = [23, 65, 155];

pub fn valid(mask: &[u8]) -> bool {
    mask.len() == PIXELS && (90..=PIXELS / 2).contains(&mask.iter().filter(|&&v| v >= 64).count())
}

#[cfg(any(target_arch = "wasm32", test))]
pub fn extract(rgba: &mut [u8], mask: &mut [u8], photo: bool) -> bool {
    if rgba.len() != PIXELS * 4 || mask.len() != PIXELS {
        return false;
    }
    for (pixel, value) in rgba.as_chunks_mut::<4>().0.iter_mut().zip(mask.iter_mut()) {
        if photo {
            let light = pixel[0].min(pixel[1]).min(pixel[2]);
            let opacity = 230u8.saturating_sub(light).min(185);
            // Round alpha * opacity / 185 to nearest without a floating-point conversion.
            pixel[3] = ((u16::from(pixel[3]) * u16::from(opacity) + 92) / 185) as u8;
            pixel[..3].copy_from_slice(&COLOR);
        }
        *value = pixel[3];
    }
    valid(mask)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coverage_bounds_and_exact_frame_size() {
        let mut mask = vec![63; PIXELS];
        let mut rgba = vec![0; PIXELS * 4];
        assert!(!extract(&mut rgba[4..], &mut mask, true));
        assert!(!valid(&mask[..PIXELS - 1]));
        for n in [89, 90, PIXELS / 2, PIXELS / 2 + 1] {
            mask[..n].fill(64);
            assert_eq!(valid(&mask), n == 90 || n == PIXELS / 2);
        }
    }
}
