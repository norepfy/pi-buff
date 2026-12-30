# pi-browse

一次设置即可跨项目、重启后接续已登录的 Chrome，底栏显示连接状态。

- 同一完整网址优先复用已打开或加载中的页面，不抢焦点。区分相似标签页、同名项和草稿。
- 保留工作页，按要求关闭指定页并保护草稿。后台只用自己的临时页，用户接手即停止操作和清理。
- 支持表单、按键、悬停、拖拽、滚动、上传、开放 Shadow DOM 和嵌套同源 iframe。可结合页面变化、截图、控制台和网络排障。

**对比基线**：优先用较弱模型在真实网站与旧版配对测试，参考 [pi-browser-use-lite](https://github.com/setwhite/pi-extensions/tree/main/packages/pi-browser-use-lite) 和 [pi-chrome](https://github.com/tianrendong/pi-chrome)。按最终页面判断成功，误操作、丢稿或泄露数据不通过。比较成功率、每次成功的 token、往返、耗时、人工干预和风控干扰，计入失败与重试。
