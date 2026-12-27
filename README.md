# kettu-weixin-bot

A WeChat (WeChat iLink / ClawBot) Bot channel plugin for [Kettu](https://www.kettu.sh).

把微信（微信 iLink / ClawBot）接入 Kettu Bot 的官方风格渠道插件。

- 插件目录：`weixin-bot/`
- 安装：在 Kettu 的 Marketplace › Discover › Plugins 搜索 WeChat Bot，或从本仓库安装 `weixin-bot` 文件夹
- 使用：打开插件页，用微信扫码登录，把得到的 Bot ID、Bot Token 和 API 地址填到 Bot 的 设置 › 入口 中，再按页面提示用 `/pair` 配对
- 仅支持私聊与文字（含微信转写的语音）；图片、文件、视频不会下载

## 开发与测试

```sh
npm test
```

测试使用来自 Kettu 官方仓库的插件测试沙箱（`test-support/`，MIT 许可）。

## 许可

MIT，详见 [LICENSE](LICENSE)。
