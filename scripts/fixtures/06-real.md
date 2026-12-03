## 先说结论

**不要在解码层做分块假设**：TCP 只保证字节顺序，不保证「一次读取 = 一条完整消息」。

三种常见错误：
一是把一次 read 当成完整帧；
二是在 UTF-8 边界上直接转换；
三是把*缓冲区大小*当成协议常量。

### 正确的做法

1. 维护一个持续累积的 `Vec<u8>` 缓冲区。
2. 循环尝试解析，失败就等下一次读取。
   - 解析成功则消费已用长度。
   - 剩余字节留到下一轮。
3. 用 `Utf8Error::valid_up_to` 处理半个字符。

核心循环如下：

```rust
let mut buf = Vec::new();
loop {
    buf.extend_from_slice(&chunk);

    while let Some(frame) = parse(&buf) {
        handle(frame);
    }

    // 这里不能 clear，否则半帧会丢
}
```

| 方案 | 复杂度 | 是否推荐 |
| --- | --- | --- |
| 每次 read 当一帧 | 低 | 否 |
| 长度前缀 + 累积缓冲 | 中 | 是 |

> 若确认对端是本机回环，可以放宽假设，但不要写进协议文档。

延迟上界是 *O(帧长)*，内存上界是一帧，参考 [帧格式建议](https://example.com/framing)；~~不要用 sleep 轮询~~。

---

行内公式 $O(n)$，块级公式：

$$
T = \sum_{i=1}^{n} t_i
$$

示意图：![缓冲示意](https://example.com/buf.png)（从略）
