//! Screen capture images: PNG encoding and the difference hash the host uses to tell whether the screen changed.

use base64::Engine as _;

/// An 8-bit RGBA image with rows top to bottom and no row padding.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RgbaImage {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl RgbaImage {
    pub fn new(width: u32, height: u32, rgba: Vec<u8>) -> Result<Self, String> {
        if width == 0 || height == 0 {
            return Err("the image is empty".to_string());
        }
        if rgba.len() != width as usize * height as usize * 4 {
            return Err(format!("the pixel buffer holds {} bytes, not {}x{}x4", rgba.len(), width, height));
        }
        Ok(Self { width, height, rgba })
    }

    /// Builds an image from Windows-style BGRA rows, as GDI and DXGI return them, forcing the alpha channel opaque.
    pub fn from_bgra_opaque(width: u32, height: u32, bgra: &[u8]) -> Result<Self, String> {
        let mut rgba = Vec::with_capacity(bgra.len());
        for pixel in bgra.chunks_exact(4) {
            rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
        }
        Self::new(width, height, rgba)
    }

    fn luma_at(&self, x: u32, y: u32) -> f64 {
        let i = (y as usize * self.width as usize + x as usize) * 4;
        0.299 * f64::from(self.rgba[i]) + 0.587 * f64::from(self.rgba[i + 1]) + 0.114 * f64::from(self.rgba[i + 2])
    }
}

/// The 64-bit difference hash as 16 lowercase hex digits: the image is reduced to 9 by 8 gray cells by averaging, and each of the 64 bits says whether a cell is brighter than the cell to its right, in row-major order from bit 0, as the macOS helper does.
pub fn dhash_hex(image: &RgbaImage) -> String {
    const COLS: u32 = 9;
    const ROWS: u32 = 8;
    let mut cells = [0u8; (COLS * ROWS) as usize];
    for row in 0..ROWS {
        let y0 = (u64::from(row) * u64::from(image.height) / u64::from(ROWS)) as u32;
        let y1 = ((u64::from(row + 1) * u64::from(image.height) / u64::from(ROWS)) as u32).max(y0 + 1).min(image.height);
        for col in 0..COLS {
            let x0 = (u64::from(col) * u64::from(image.width) / u64::from(COLS)) as u32;
            let x1 = ((u64::from(col + 1) * u64::from(image.width) / u64::from(COLS)) as u32).max(x0 + 1).min(image.width);
            let mut sum = 0.0;
            let mut count = 0.0;
            for y in y0..y1 {
                for x in x0..x1 {
                    sum += image.luma_at(x, y);
                    count += 1.0;
                }
            }
            cells[(row * COLS + col) as usize] = (sum / count).round() as u8;
        }
    }
    dhash_from_gray_cells(&cells)
}

/// The hash of a 9 by 8 gray grid, row-major.
pub fn dhash_from_gray_cells(cells: &[u8]) -> String {
    let mut hash: u64 = 0;
    let mut bit = 0u32;
    for row in 0..8usize {
        for col in 0..8usize {
            if cells[row * 9 + col] > cells[row * 9 + col + 1] {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    format!("{hash:016x}")
}

/// Encodes the image as a PNG.
pub fn encode_png(image: &RgbaImage) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, image.width, image.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(&image.rgba).map_err(|e| e.to_string())?;
    }
    Ok(out)
}

/// Decodes a PNG of any color type and bit depth into 8-bit RGBA, as a desktop's screenshot portal hands one back as a file.
pub fn decode_png(bytes: &[u8]) -> Result<RgbaImage, String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|e| format!("the PNG could not be read: {e}"))?;
    let mut buffer = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buffer).map_err(|e| format!("the PNG could not be decoded: {e}"))?;
    let pixels = &buffer[..info.buffer_size()];
    let rgba: Vec<u8> = match info.color_type {
        png::ColorType::Rgba => pixels.to_vec(),
        png::ColorType::Rgb => pixels.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        png::ColorType::Grayscale => pixels.iter().flat_map(|g| [*g, *g, *g, 255]).collect(),
        png::ColorType::GrayscaleAlpha => pixels.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        png::ColorType::Indexed => return Err("an indexed PNG was not expanded".to_string()),
    };
    RgbaImage::new(info.width, info.height, rgba)
}

pub fn base64_encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(width: u32, height: u32, value: u8) -> RgbaImage {
        RgbaImage::new(width, height, vec![value; width as usize * height as usize * 4]).unwrap()
    }

    #[test]
    fn a_left_to_right_fade_sets_every_bit_and_a_reverse_fade_sets_none() {
        let mut fade = Vec::new();
        for _y in 0..80 {
            for x in 0..90u32 {
                let v = 255 - (x * 255 / 89) as u8;
                fade.extend_from_slice(&[v, v, v, 255]);
            }
        }
        let image = RgbaImage::new(90, 80, fade.clone()).unwrap();
        assert_eq!(dhash_hex(&image), "ffffffffffffffff");

        let mut reverse = Vec::new();
        for pixel in fade.chunks_exact(4).collect::<Vec<_>>().chunks(90) {
            for p in pixel.iter().rev() {
                reverse.extend_from_slice(p);
            }
        }
        assert_eq!(dhash_hex(&RgbaImage::new(90, 80, reverse).unwrap()), "0000000000000000");
    }

    #[test]
    fn a_flat_image_hashes_to_zero_and_tiny_images_do_not_panic() {
        assert_eq!(dhash_hex(&solid(64, 64, 200)), "0000000000000000");
        assert_eq!(dhash_hex(&solid(1, 1, 7)), "0000000000000000");
        assert_eq!(dhash_hex(&solid(3, 2, 7)), "0000000000000000");
    }

    #[test]
    fn the_cell_hash_matches_the_reference_gradient() {
        let mut gradient = [0u8; 72];
        for row in 0..8 {
            for col in 0..9 {
                gradient[row * 9 + col] = (9 - col) as u8 * 20;
            }
        }
        assert_eq!(dhash_from_gray_cells(&gradient), "ffffffffffffffff");
        gradient[0] = 0;
        assert_eq!(dhash_from_gray_cells(&gradient), "fffffffffffffffe");
    }

    #[test]
    fn bgra_input_is_reordered_and_made_opaque() {
        let image = RgbaImage::from_bgra_opaque(1, 1, &[10, 20, 30, 0]).unwrap();
        assert_eq!(image.rgba, vec![30, 20, 10, 255]);
        assert!(RgbaImage::from_bgra_opaque(2, 1, &[0; 4]).is_err());
        assert!(RgbaImage::new(0, 5, vec![]).is_err());
    }

    #[test]
    fn a_png_decodes_back_to_the_pixels_it_was_encoded_from_and_rgb_gains_an_opaque_alpha() {
        let image = RgbaImage::new(2, 1, vec![9, 8, 7, 255, 1, 2, 3, 128]).unwrap();
        assert_eq!(decode_png(&encode_png(&image).unwrap()).unwrap(), image);

        let mut rgb = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut rgb, 2, 1);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&[10, 20, 30, 40, 50, 60]).unwrap();
        }
        assert_eq!(decode_png(&rgb).unwrap().rgba, vec![10, 20, 30, 255, 40, 50, 60, 255]);
        assert!(decode_png(b"not a png").is_err());
    }

    #[test]
    fn png_round_trips_through_a_decoder() {
        let image = RgbaImage::new(2, 2, vec![1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 10, 11, 12, 255]).unwrap();
        let bytes = encode_png(&image).unwrap();
        assert_eq!(&bytes[1..4], b"PNG");
        let mut reader = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
        let mut buffer = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buffer).unwrap();
        assert_eq!((info.width, info.height), (2, 2));
        assert_eq!(&buffer[..16], &image.rgba[..]);
        assert_eq!(base64_encode(b"hi"), "aGk=");
    }
}
