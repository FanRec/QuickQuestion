//! 更新检查的外部契约验证。默认忽略（需访问 github.com），发版前手动跑：
//!   cargo test --test update_live -- --ignored --nocapture
//!
//! 不放进 CI：外网会让流水线随机变红；而用 mock 验证这条契约没有意义——
//! mock 只能证明"我以为 GitHub 长这样"，不能证明它现在仍是这样。

use quickquestion_lib::update;

#[tokio::test]
#[ignore = "requires network access to github.com"]
async fn latest_release_tag_follows_the_version_contract() {
    let tag = update::fetch_latest_tag()
        .await
        .expect("请求不应失败")
        .expect("latest 应指向一个已发布的 tag");

    assert!(
        update::parse_version(&tag).is_some(),
        "tag 必须符合 vX.Y.Z 契约，实际为 {tag:?}（不符合时所有老客户端都会停止提示）"
    );
    assert!(
        update::is_newer(&tag, "0.0.1"),
        "最新 tag 应大于 0.0.1，实际为 {tag:?}"
    );
}
