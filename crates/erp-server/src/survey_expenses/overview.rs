//! WGS84 project overview for the 560 × 280 survey cost map.
//! This is a display transform only. Original project coordinates stay unchanged.
use serde::Serialize;
use uuid::Uuid;

#[derive(Serialize)]
pub(super) struct Overview {
    markers: Vec<Marker>,
    meridians: Vec<Tick>,
    parallels: Vec<Tick>,
}

#[derive(Serialize)]
struct Marker {
    project_id: Uuid,
    x: f64,
    y: f64,
}

#[derive(Serialize, Clone)]
struct Tick {
    pixel: f64,
    degrees: f64,
}

const CENTER_X: f64 = 280.0;
const CENTER_Y: f64 = 128.0;

pub(super) fn project(points: impl Iterator<Item = (Uuid, f64, f64)>) -> Option<Overview> {
    let points: Vec<_> = points
        .filter(|&(_, lon, lat)| (-180.0..=180.0).contains(&lon) && (-90.0..=90.0).contains(&lat))
        .collect();
    let &(_, x, y) = points.first()?;
    let (mut west, mut east, mut south, mut north) = (x, x, y, y);
    for &(_, lon, lat) in &points {
        west = west.min(lon);
        east = east.max(lon);
        south = south.min(lat);
        north = north.max(lat);
    }
    let lon = (west + east) / 2.0;
    let lat = (north + south) / 2.0;
    let cosine = lat.to_radians().cos().max(0.001);
    let scale =
        (420.0 / ((east - west) * cosine).max(0.008)).min(180.0 / (north - south).max(0.005));
    let markers = points
        .into_iter()
        .map(|(project_id, x, y)| Marker {
            project_id,
            x: CENTER_X + (x - lon) * scale * cosine,
            y: CENTER_Y - (y - lat) * scale,
        })
        .collect();
    let meridians = [90., 185., 280., 375., 470.]
        .map(|pixel| Tick {
            pixel,
            degrees: lon + (pixel - CENTER_X) / (scale * cosine),
        })
        .to_vec();
    let parallels = [36., 82., 128., 174., 220.]
        .map(|pixel| Tick {
            pixel,
            degrees: lat + (CENTER_Y - pixel) / scale,
        })
        .to_vec();
    Some(Overview {
        markers,
        meridians,
        parallels,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_invalid_and_single_point_extents() {
        assert!(project(std::iter::empty()).is_none());
        let id = Uuid::from_u128(1);
        let map =
            project([(id, 106., 10.), (id, f64::NAN, 10.), (id, 100., 91.)].into_iter()).unwrap();
        assert_eq!(map.markers.len(), 1);
        assert_eq!((map.markers[0].x, map.markers[0].y), (280., 128.));
        assert_eq!(map.meridians[2].degrees, 106.);
        assert_eq!(map.parallels[2].degrees, 10.);
    }

    #[test]
    fn preserves_identity_orientation_and_fit_at_extremes() {
        let a = Uuid::from_u128(1);
        let b = Uuid::from_u128(2);
        for (south, north) in [(-90., 90.), (90., 90.), (10., 11.)] {
            let map = project([(a, -180., south), (b, 180., north)].into_iter()).unwrap();
            assert_eq!(map.markers[0].project_id, a);
            assert_eq!(map.markers[1].project_id, b);
            assert!(map.markers[0].x < map.markers[1].x);
            assert!(map.markers[0].y >= map.markers[1].y);
            for p in map.markers {
                assert!((p.x - CENTER_X).abs() <= 210.000001);
                assert!((p.y - CENTER_Y).abs() <= 90.000001);
            }
        }
    }
}
