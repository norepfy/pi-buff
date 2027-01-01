# bilibili-download

按 URL、BV 或 AV 号下载当前账号可访问的 MP4，可选清晰度和路径。分 P 以指定值为先，其次链接参数，默认第 1 集。

下载能力参考 [Bilibili Thread Ripper（BTR）](https://github.com/MrTangLuyao/Bilibili-thread-ripper) 的分块并行下载与多 CDN 调度思路，以提高下载速度和稳定性。

校验完整后写入，默认不覆盖。报告路径、大小和耗时，支持单行 JSON 和成败退出码。
