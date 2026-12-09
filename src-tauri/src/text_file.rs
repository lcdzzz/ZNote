use encoding_rs::{Encoding, GB18030, UTF_16BE, UTF_16LE, UTF_8, WINDOWS_1252};

fn encoding(bytes: &[u8]) -> (&'static Encoding, usize) {
    if let Some(bom) = Encoding::for_bom(bytes) {
        bom
    } else if std::str::from_utf8(bytes).is_ok() {
        (UTF_8, 0)
    } else if GB18030
        .decode_without_bom_handling_and_without_replacement(bytes)
        .is_some()
    {
        (GB18030, 0)
    } else {
        (WINDOWS_1252, 0)
    }
}

pub fn decode(bytes: &[u8]) -> String {
    let (encoding, prefix) = encoding(bytes);
    encoding
        .decode_without_bom_handling(&bytes[prefix..])
        .0
        .into_owned()
}

pub fn encode(text: &str, original: &[u8]) -> Result<Vec<u8>, String> {
    let (encoding, prefix) = encoding(original);
    if encoding.decode_without_bom_handling(&original[prefix..]).1 {
        return Err("原文件包含无效的编码内容，请另存为 UTF-8 草稿。".into());
    }
    let mut bytes = original[..prefix].to_vec();
    if encoding == UTF_16LE {
        bytes.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
    } else if encoding == UTF_16BE {
        bytes.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
    } else {
        let (encoded, _, errors) = encoding.encode(text);
        if errors {
            return Err("原文件编码无法保存部分字符，请另存为 UTF-8 草稿。".into());
        }
        bytes.extend_from_slice(&encoded);
    }
    Ok(bytes)
}
