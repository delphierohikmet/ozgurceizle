//! Joins fragmented MP4 (CMAF) tracks that arrive as separate HLS renditions:
//! one file with the picture, one per audio track, into a single MP4.
//!
//! Nothing is re-encoded. The audio `trak` / `trex` boxes are added to the
//! video's `moov` under new track numbers, and the fragments (`moof` + `mdat`)
//! of all files are written one after another in time order. A fragment points
//! at its samples relative to its own `moof`, so it can move as a whole.

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

/// `moov` and `moof` are small; anything bigger is not what we expect.
const MAX_HEADER: u64 = 64 * 1024 * 1024;

/// One audio rendition.
#[derive(Debug, Clone)]
pub struct AudioInput {
    pub path: PathBuf,
    /// ISO 639-2/T three-letter code ("tur", "eng", "und").
    pub language: String,
}

type Result<T> = std::result::Result<T, String>;

fn broken() -> String {
    "MP4 yapısı okunamadı".into()
}

fn be32(b: &[u8], at: usize) -> Result<u32> {
    let bytes = b.get(at..at + 4).ok_or_else(broken)?;
    Ok(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn be64(b: &[u8], at: usize) -> Result<u64> {
    Ok((u64::from(be32(b, at)?) << 32) | u64::from(be32(b, at + 4)?))
}

fn put32(b: &mut [u8], at: usize, value: u32) -> Result<()> {
    b.get_mut(at..at + 4)
        .ok_or_else(broken)?
        .copy_from_slice(&value.to_be_bytes());
    Ok(())
}

/// `(type, start, end)` of each box inside `b[from..to]`.
fn boxes(b: &[u8], from: usize, to: usize) -> Result<Vec<([u8; 4], usize, usize)>> {
    let mut list = Vec::new();
    let mut at = from;
    while at + 8 <= to {
        let size = be32(b, at)? as usize;
        // 64-bit and "to the end" sizes do not occur inside moov / moof.
        if size < 8 || at + size > to {
            return Err(broken());
        }
        list.push(([b[at + 4], b[at + 5], b[at + 6], b[at + 7]], at, at + size));
        at += size;
    }
    Ok(list)
}

fn child(b: &[u8], from: usize, to: usize, kind: &[u8; 4]) -> Result<(usize, usize)> {
    boxes(b, from, to)?
        .into_iter()
        .find(|(k, _, _)| k == kind)
        .map(|(_, s, e)| (s, e))
        .ok_or_else(broken)
}

fn make_box(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len() + 8);
    out.extend_from_slice(&(body.len() as u32 + 8).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(body);
    out
}

/// Byte offset of a field that follows two times in a full box (`tkhd`, `mdhd`).
fn after_times(b: &[u8], start: usize) -> usize {
    start + if b.get(start + 8) == Some(&1) { 28 } else { 20 }
}

struct Fragment {
    /// Seconds at which it starts.
    time: f64,
    moof: Vec<u8>,
    /// Where the bytes after the `moof` (its `mdat`) are in the file.
    data: (u64, u64),
}

struct Track {
    file: BufReader<File>,
    trak: Vec<u8>,
    trex: Vec<u8>,
    moov: Vec<u8>,
    ftyp: Vec<u8>,
    fragments: Vec<Fragment>,
}

/// Reads a file with exactly one track, giving that track the number `id`.
fn read_track(path: &Path, id: u32, language: Option<&str>) -> Result<Track> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut file = BufReader::with_capacity(1 << 18, file);
    let (mut ftyp, mut moov) = (Vec::new(), Vec::new());
    let mut raw: Vec<(Vec<u8>, u64, u64)> = Vec::new();
    let mut at = 0u64;
    while at + 8 <= len {
        file.seek(SeekFrom::Start(at)).map_err(|e| e.to_string())?;
        let mut head = [0u8; 16];
        file.read_exact(&mut head[..8]).map_err(|e| e.to_string())?;
        let mut size = u64::from(be32(&head, 0)?);
        if size == 1 {
            file.read_exact(&mut head[8..]).map_err(|e| e.to_string())?;
            size = be64(&head, 8)?;
        } else if size == 0 {
            size = len - at;
        }
        if size < 8 || at + size > len {
            return Err(broken());
        }
        let kind = &head[4..8];
        match kind {
            b"ftyp" | b"moov" | b"moof" => {
                if size > MAX_HEADER {
                    return Err(broken());
                }
                let mut data = vec![0u8; size as usize];
                file.seek(SeekFrom::Start(at)).map_err(|e| e.to_string())?;
                file.read_exact(&mut data).map_err(|e| e.to_string())?;
                match kind {
                    b"ftyp" if ftyp.is_empty() => ftyp = data,
                    b"moov" if moov.is_empty() => moov = data,
                    b"moof" => raw.push((data, at + size, at + size)),
                    _ => {}
                }
            }
            b"mdat" => match raw.last_mut() {
                // Must follow its moof directly, or the offsets would be off.
                Some(last) if last.2 == at => last.2 = at + size,
                _ => return Err(broken()),
            },
            _ => {}
        }
        at += size;
    }
    if moov.is_empty() || raw.is_empty() {
        return Err(broken());
    }

    let end = moov.len();
    let traks: Vec<_> = boxes(&moov, 8, end)?
        .into_iter()
        .filter(|(k, _, _)| k == b"trak")
        .collect();
    let &[(_, s, e)] = &traks[..] else {
        return Err("dosyada birden çok iz var".into());
    };
    let mut trak = moov[s..e].to_vec();
    let (tkhd, _) = child(&trak, 8, trak.len(), b"tkhd")?;
    let id_at = after_times(&trak, tkhd);
    let old_id = be32(&trak, id_at)?;
    put32(&mut trak, id_at, id)?;
    let (mdia, mdia_end) = child(&trak, 8, trak.len(), b"mdia")?;
    let (mdhd, _) = child(&trak, mdia + 8, mdia_end, b"mdhd")?;
    let scale_at = after_times(&trak, mdhd);
    let timescale = be32(&trak, scale_at)?;
    if timescale == 0 {
        return Err(broken());
    }
    if let Some(code) = language.map(str::as_bytes).filter(|c| c.len() == 3) {
        // timescale, duration (4 or 8 bytes), then three 5-bit letters.
        let long = trak.get(mdhd + 8) == Some(&1);
        let at = scale_at + 4 + if long { 8 } else { 4 };
        let packed = code.iter().fold(0u16, |n, c| {
            (n << 5) | u16::from(c.wrapping_sub(0x60) & 0x1f)
        });
        trak.get_mut(at..at + 2)
            .ok_or_else(broken)?
            .copy_from_slice(&packed.to_be_bytes());
    }
    let (mvex, mvex_end) = child(&moov, 8, end, b"mvex")?;
    let (s, e) = child(&moov, mvex + 8, mvex_end, b"trex")?;
    let mut trex = moov[s..e].to_vec();
    put32(&mut trex, 12, id)?;

    let mut fragments = Vec::with_capacity(raw.len());
    for (mut moof, from, to) in raw {
        let mut time = None;
        let trafs: Vec<_> = boxes(&moof, 8, moof.len())?
            .into_iter()
            .filter(|(k, _, _)| k == b"traf")
            .collect();
        for (_, s, e) in trafs {
            let (tfhd, _) = child(&moof, s + 8, e, b"tfhd")?;
            // An absolute data offset would point into the old file.
            if be32(&moof, tfhd + 8)? & 1 != 0 || be32(&moof, tfhd + 12)? != old_id {
                return Err(broken());
            }
            put32(&mut moof, tfhd + 12, id)?;
            let (tfdt, _) = child(&moof, s + 8, e, b"tfdt")?;
            let start = if moof[tfdt + 8] == 1 {
                be64(&moof, tfdt + 12)?
            } else {
                u64::from(be32(&moof, tfdt + 12)?)
            };
            time.get_or_insert(start as f64 / f64::from(timescale));
        }
        fragments.push(Fragment {
            time: time.ok_or_else(broken)?,
            moof,
            data: (from, to - from),
        });
    }
    Ok(Track {
        file,
        trak,
        trex,
        moov,
        ftyp,
        fragments,
    })
}

/// Joins `video` (one track) and every audio file into `out`. The inputs are
/// left alone; on an error `out` may be half written.
pub fn join(video: &Path, audio: &[AudioInput], out: &Path) -> Result<()> {
    let mut tracks = vec![read_track(video, 1, None)?];
    for (n, a) in audio.iter().enumerate() {
        tracks.push(read_track(&a.path, n as u32 + 2, Some(&a.language))?);
    }

    // The video's moov, with all tracks; `trak` and `mvex` are written anew.
    let moov = &tracks[0].moov;
    let mut body = Vec::new();
    let mut mvex = Vec::new();
    for (kind, s, e) in boxes(moov, 8, moov.len())? {
        match &kind {
            b"trak" => {}
            b"mvex" => {
                for (kind, s, e) in boxes(moov, s + 8, e)? {
                    if &kind != b"trex" {
                        mvex.extend_from_slice(&moov[s..e]);
                    }
                }
            }
            b"mvhd" => {
                let mut mvhd = moov[s..e].to_vec();
                let at = mvhd.len() - 4;
                put32(&mut mvhd, at, tracks.len() as u32 + 1)?; // next free track number
                body.extend_from_slice(&mvhd);
            }
            _ => body.extend_from_slice(&moov[s..e]),
        }
    }
    for t in &tracks {
        body.extend_from_slice(&t.trak);
        mvex.extend_from_slice(&t.trex);
    }
    body.extend_from_slice(&make_box(b"mvex", &mvex));

    let io = |e: std::io::Error| format!("diske yazılamadı: {e}");
    let mut file = BufWriter::with_capacity(1 << 20, File::create(out).map_err(io)?);
    file.write_all(&tracks[0].ftyp).map_err(io)?;
    file.write_all(&make_box(b"moov", &body)).map_err(io)?;

    // Always the earliest fragment not yet written; the picture first on a tie.
    let mut next = vec![0usize; tracks.len()];
    let mut sequence = 0u32;
    loop {
        let earliest = (0..tracks.len())
            .filter_map(|t| tracks[t].fragments.get(next[t]).map(|f| (t, f.time)))
            .min_by(|a, b| a.1.total_cmp(&b.1));
        let Some((t, _)) = earliest else { break };
        let track = &mut tracks[t];
        let fragment = &mut track.fragments[next[t]];
        next[t] += 1;
        sequence += 1;
        let (mfhd, _) = child(&fragment.moof, 8, fragment.moof.len(), b"mfhd")?;
        put32(&mut fragment.moof, mfhd + 12, sequence)?;
        file.write_all(&fragment.moof).map_err(io)?;
        let (from, len) = fragment.data;
        track
            .file
            .seek(SeekFrom::Start(from))
            .map_err(|e| e.to_string())?;
        let copied = std::io::copy(&mut (&mut track.file).take(len), &mut file).map_err(io)?;
        if copied != len {
            return Err(broken());
        }
    }
    file.flush().map_err(io)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn full(kind: &[u8; 4], body: &[u32]) -> Vec<u8> {
        let mut b = vec![0u8; 4]; // version 0, no flags
        body.iter()
            .for_each(|v| b.extend_from_slice(&v.to_be_bytes()));
        make_box(kind, &b)
    }

    /// A one-track file: `(time, payload)` fragments at 1000 ticks per second.
    pub(crate) fn sample(id: u32, fragments: &[(u32, &[u8])]) -> Vec<u8> {
        let mdhd = full(b"mdhd", &[0, 0, 1000, 0, 0]);
        let trak = [full(b"tkhd", &[0, 0, id, 0, 0]), make_box(b"mdia", &mdhd)].concat();
        let moov = [
            full(b"mvhd", &[0, 0, 1000, 0, 2]),
            make_box(b"trak", &trak),
            make_box(b"mvex", &full(b"trex", &[id, 1, 0, 0, 0])),
        ]
        .concat();
        let mut out = [make_box(b"ftyp", b"iso6"), make_box(b"moov", &moov)].concat();
        for (time, data) in fragments {
            let traf = [full(b"tfhd", &[id]), full(b"tfdt", &[*time])].concat();
            let moof = [full(b"mfhd", &[1]), make_box(b"traf", &traf)].concat();
            out.extend(make_box(b"styp", b"msdh"));
            out.extend(make_box(b"moof", &moof));
            out.extend(make_box(b"mdat", data));
        }
        out
    }

    #[test]
    fn tracks_are_joined_in_time_order() {
        let dir = std::env::temp_dir().join(format!("oz-fmp4-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (v, a, out) = (dir.join("v.mp4"), dir.join("a.mp4"), dir.join("out.mp4"));
        std::fs::write(&v, sample(1, &[(0, b"V0"), (4000, b"V1")])).unwrap();
        std::fs::write(&a, sample(1, &[(0, b"A0"), (2000, b"A1"), (4000, b"A2")])).unwrap();
        let audio = [AudioInput {
            path: a.clone(),
            language: "tur".into(),
        }];
        join(&v, &audio, &out).unwrap();

        let b = std::fs::read(&out).unwrap();
        let top = boxes(&b, 0, b.len()).unwrap();
        let data: Vec<&[u8]> = top
            .iter()
            .filter(|(k, _, _)| k == b"mdat")
            .map(|&(_, s, e)| &b[s + 8..e])
            .collect();
        assert_eq!(data, [b"V0", b"A0", b"A1", b"V1", b"A2"]);
        let ids: Vec<u32> = top
            .iter()
            .filter(|(k, _, _)| k == b"moof")
            .map(|&(_, s, e)| {
                let (traf, end) = child(&b, s + 8, e, b"traf").unwrap();
                let (tfhd, _) = child(&b, traf + 8, end, b"tfhd").unwrap();
                be32(&b, tfhd + 12).unwrap()
            })
            .collect();
        assert_eq!(ids, [1, 2, 2, 1, 2]);

        // A cut-off file is refused, not joined wrongly.
        let whole = std::fs::read(&a).unwrap();
        std::fs::write(&a, &whole[..whole.len() - 1]).unwrap();
        assert!(join(&v, &audio, &out).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
