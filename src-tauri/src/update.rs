//! 更新检查：只读 GitHub Releases 的版本号，不下载、不安装。
//!
//! 请求的是 HTML 站点的 `/releases/latest` 重定向（未认证 API 每小时只有 60 次，
//! 且按 IP 共享），只要 302 的 `Location` 尾段即为最新 tag。
//! 未发布的草稿与标了 prerelease 的版本不会出现在 `latest` 上。

use std::time::Duration;

use crate::error::AppError;

/// 永远指向最新已发布版本的固定地址；跳转目标也用它，绝不拼接解析出的 tag。
pub const RELEASES_LATEST: &str = "https://github.com/FanRec/QuickQuestion/releases/latest";

const TAG_MARK: &str = "/releases/tag/";

/// 解析 `vX.Y.Z` / `X.Y.Z`。两段、四段、带 rc/pre 后缀、非数字一律判为非法：
/// 宁可漏报一次，也不把无法比较的字符串当成新版本。
pub fn parse_version(raw: &str) -> Option<(u64, u64, u64)> {
    let s = raw.trim();
    // 只容忍一个前缀 v；"vv1.2.3" 这类不该被当作合法版本放进来。
    let s = s
        .strip_prefix('v')
        .or_else(|| s.strip_prefix('V'))
        .unwrap_or(s);
    let mut parts = s.split('.');
    let (major, minor, patch) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    Some((major.parse().ok()?, minor.parse().ok()?, patch.parse().ok()?))
}

/// 从 302 的 `Location` 里取 tag。tag 属于不可信输入，
/// 含 query、fragment、路径分隔符或首尾空白的一律丢弃，避免后续被拼进 URL。
pub fn tag_from_location(location: &str) -> Option<String> {
    let tag = location.split(TAG_MARK).nth(1)?;
    if tag.trim() != tag || tag.contains('?') || tag.contains('#') || tag.contains('/') {
        return None;
    }
    parse_version(tag).map(|_| tag.to_string())
}

/// 严格按三段数字比较。字符串比较会把 `0.1.10` 判成小于 `0.1.9`。
pub fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

/// 取最新 tag。`Ok(None)` 表示"没拿到可比较的版本"（尚无发布、或响应不再是
/// 重定向）：传输层没出错，但结论不可用。调用方（`check_update`）会把它当成
/// "这次没查成"上报，而不是"已是最新"——不知道就别假装知道。
pub async fn fetch_latest_tag() -> Result<Option<String>, AppError> {
    let client = reqwest::Client::builder()
        // 必须关掉自动跟随：跟随之后拿到的是 HTML 页面，Location 就丢了。
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(6))
        .user_agent(concat!("QuickQuestion/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::msg(format!("检查更新失败：{e}")))?;

    let resp = client
        .get(RELEASES_LATEST)
        .send()
        .await
        .map_err(|e| AppError::msg(format!("检查更新失败：{e}")))?;

    // 404 = 还没有任何已发布版本，按"无更新"处理，不当作错误。
    if !resp.status().is_redirection() {
        return Ok(None);
    }

    Ok(resp
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .and_then(tag_from_location))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_version_accepts_three_segments_with_optional_v() {
        assert_eq!(parse_version("v0.1.3"), Some((0, 1, 3)));
        assert_eq!(parse_version("0.1.3"), Some((0, 1, 3)));
        assert_eq!(parse_version("  v12.34.56  "), Some((12, 34, 56)));
    }

    #[test]
    fn parse_version_rejects_non_three_segment_forms() {
        for raw in ["0.1.3-rc1", "1.2", "1.2.3.4", "1..3", "1.2.x", "", "v", "vv1.2.3"] {
            assert_eq!(parse_version(raw), None, "应拒绝 {raw:?}");
        }
    }

    #[test]
    fn tag_from_location_extracts_tag() {
        let loc = "https://github.com/FanRec/QuickQuestion/releases/tag/v0.1.4";
        assert_eq!(tag_from_location(loc).as_deref(), Some("v0.1.4"));
    }

    /// tag 会被拿去展示与比较，任何拼接成分都必须在入口处丢弃。
    #[test]
    fn tag_from_location_rejects_smuggled_input() {
        let base = "https://github.com/FanRec/QuickQuestion/releases/tag/";
        for tail in [
            "v0.1.4?x=1",
            "v0.1.4#frag",
            "v0.1.4/extra",
            "../../evil",
            "",
            " v0.1.4",
            "v0.1.4 ",
        ] {
            let loc = format!("{base}{tail}");
            assert_eq!(tag_from_location(&loc), None, "应拒绝 {loc:?}");
        }
        assert_eq!(
            tag_from_location("https://github.com/FanRec/QuickQuestion/releases"),
            None
        );
    }

    #[test]
    fn is_newer_compares_numerically() {
        assert!(is_newer("v0.1.4", "0.1.3"));
        // 字符串比较会在这里出错："0.1.10" < "0.1.9"
        assert!(is_newer("0.1.10", "0.1.9"));
        assert!(is_newer("0.2.0", "0.1.99"));
        assert!(!is_newer("0.1.3", "0.1.3"));
        assert!(!is_newer("0.1.2", "0.1.3"));
    }

    #[test]
    fn is_newer_is_false_on_unparsable_input() {
        assert!(!is_newer("v0.1.4-rc1", "0.1.3"));
        assert!(!is_newer("0.1.4", "dev"));
    }
}
