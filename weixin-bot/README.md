Talk to your Kettu Bots in WeChat over the official WeChat iLink (ClawBot) long polling protocol, directly from your computer. No public server, callback address or cloud relay is needed.

Each Bot gets a WeChat bot of its own. Open this plugin's page, scan the QR code with WeChat, and you get a Bot ID, a bot token and an API address. Paste them into that Bot's WeChat connection. Your private chat with the WeChat bot is one session, and only private chats are handled.

Set it up
1. In Kettu, open the WeChat Bot plugin page and generate the QR code.
2. Scan it with WeChat on your phone and confirm the login. If WeChat shows a number on the phone, type it on the page. WeChat needs a recent version with the ClawBot feature: iOS 8.0.70 or newer, Android 8.0.69 or newer, or macOS 4.1.8.67 or newer. The feature may still be rolling out to some accounts.
3. Copy the Bot ID, Bot token and API address shown on the page. In Kettu, open the Bot, go to Settings, then Entries, add WeChat and paste them. The token stays in the key store of this computer, which polls WeChat and sends the replies.
4. Get a pairing code on the Bot's Entries page and send /pair followed by the code to the WeChat bot in a private chat.

What makes a new session
Each private chat with the WeChat bot is one session. Group chats are not handled.

Who may ask
- You, the paired WeChat account: the Bot does what you ask.
- Everyone else: no answer. On the Bot's Entries page you can let them ask, with every change waiting for your approval, or let the Bot do what they ask.
Messages from other bots are ignored unless Kettu supports roles.

What arrives
Text, voice messages that WeChat transcribes, and quoted messages come through. Images, files and videos are not downloaded: the Bot sees only a short placeholder such as [image]. Replies are split into messages of about 2000 characters when they are longer.

The connection test checks the format of the values and does not call WeChat, so a wrong token is reported on the Bot's Entries page after connecting. One WeChat bot should be polled from one place. If WeChat reports the session as stale, the plugin waits an hour and tries again.

What it may do
It may only reach weixin.qq.com hosts over HTTPS and pass messages between your WeChat bot and your Kettu Bots. It cannot read your local files, run commands, or approve permission requests from WeChat: approvals always happen inside Kettu. The bot token is kept by Kettu in the key store, not in the plugin's own storage.

Credits
The plugin is MIT licensed and follows the patterns of the KettuAI/plugins bot channel plugins. The QR code is drawn with qrcode-generator by Kazuhiko Arase, also MIT licensed. The WeChat name and logo belong to their owner and are used here only to identify the service.
