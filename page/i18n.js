// English source strings; the window's language (magpie.theme.lang) picks
// zh, zh-TW, ja or de. A string with no entry shows in English.
(function () {
  "use strict"
  var T = {
    "Notify": { zh: "通知", "zh-TW": "通知", ja: "通知", de: "Benachrichtigungen" },
    "Notifications on": { zh: "开启通知", "zh-TW": "開啟通知", ja: "通知をオン", de: "Benachrichtigungen an" },
    "Channels": { zh: "渠道", "zh-TW": "管道", ja: "チャンネル", de: "Kanäle" },
    "Add channel": { zh: "添加渠道", "zh-TW": "新增管道", ja: "チャンネルを追加", de: "Kanal hinzufügen" },
    "No channel yet. Nothing is sent.": { zh: "还没有渠道，不会发送任何推送。", "zh-TW": "還沒有管道，不會發送任何推播。", ja: "チャンネルがありません。何も送信されません。", de: "Noch kein Kanal. Es wird nichts gesendet." },
    "Remove": { zh: "删除", "zh-TW": "刪除", ja: "削除", de: "Entfernen" },
    "Sending": { zh: "发送", "zh-TW": "發送", ja: "送信", de: "Senden" },
    "Incomplete, skipped": { zh: "未填完整，已跳过", "zh-TW": "未填完整，已略過", ja: "未入力のためスキップ", de: "Unvollständig, übersprungen" },
    "When to send": { zh: "何时推送", "zh-TW": "何時推播", ja: "送信する条件", de: "Wann senden" },
    "Only turns longer than (minutes)": { zh: "只推送超过（分钟）的任务", "zh-TW": "只推播超過（分鐘）的任務", ja: "この時間（分）を超えたターンのみ", de: "Nur Durchläufe länger als (Minuten)" },
    "One push per conversation every (seconds)": { zh: "同一会话推送间隔（秒）", "zh-TW": "同一對話推播間隔（秒）", ja: "同じ会話への送信間隔（秒）", de: "Eine Meldung je Unterhaltung alle (Sekunden)" },
    "Turns that end in an error": { zh: "出错结束的任务", "zh-TW": "出錯結束的任務", ja: "エラーで終わったターン", de: "Durchläufe, die mit Fehler enden" },
    "Turns stopped by the user (Esc in Claude Code)": { zh: "被用户中断的任务（Claude Code 里按 Esc）", "zh-TW": "被使用者中斷的任務（Claude Code 裡按 Esc）", ja: "ユーザーが中断したターン（Claude Code で Esc）", de: "Vom Benutzer gestoppte Durchläufe (Esc in Claude Code)" },
    "Account needs signing in again": { zh: "账号需要重新登录", "zh-TW": "帳號需要重新登入", ja: "アカウントの再サインインが必要", de: "Konto muss neu angemeldet werden" },
    "Include the start of the reply": { zh: "附上回复开头", "zh-TW": "附上回覆開頭", ja: "返信の冒頭を含める", de: "Anfang der Antwort anhängen" },
    "Also gateway-key and remote requests": { zh: "也包括网关密钥和远程设备的请求", "zh-TW": "也包括閘道金鑰和遠端裝置的請求", ja: "ゲートウェイキーとリモートのリクエストも対象", de: "Auch Gateway-Key- und Remote-Anfragen" },
    "Only these agents (ids, comma separated)": { zh: "只限这些 agent（id，逗号分隔，留空为全部）", "zh-TW": "只限這些 agent（id，逗號分隔，留空為全部）", ja: "対象 agent（id をカンマ区切り、空欄は全て）", de: "Nur diese Agents (IDs, kommagetrennt, leer: alle)" },
    "Language of the push": { zh: "推送语言", "zh-TW": "推播語言", ja: "通知の言語", de: "Sprache der Meldung" },
    "Status screen (ntfy)": { zh: "状态屏幕（ntfy）", "zh-TW": "狀態螢幕（ntfy）", ja: "ステータス画面（ntfy）", de: "Statusbildschirm (ntfy)" },
    "Status screen on": { zh: "开启状态屏幕", "zh-TW": "開啟狀態螢幕", ja: "ステータス画面をオン", de: "Statusbildschirm an" },
    "Heartbeat every (seconds, 0 off)": { zh: "心跳间隔（秒，0 关闭）", "zh-TW": "心跳間隔（秒，0 關閉）", ja: "ハートビート間隔（秒、0 でオフ）", de: "Herzschlag alle (Sekunden, 0 aus)" },
    "Context window (tokens, 0 off)": { zh: "上下文窗口（tokens，0 关闭）", "zh-TW": "上下文視窗（tokens，0 關閉）", ja: "コンテキストウィンドウ（tokens、0 でオフ）", de: "Kontextfenster (Tokens, 0 aus)" },
    "Show what was asked": { zh: "显示提问内容", "zh-TW": "顯示提問內容", ja: "質問内容を表示", de: "Gestellte Frage anzeigen" },
    "Show tool inputs": { zh: "显示工具入参", "zh-TW": "顯示工具參數", ja: "ツール入力を表示", de: "Tool-Eingaben anzeigen" },
    "Payload format": { zh: "消息格式", "zh-TW": "訊息格式", ja: "メッセージ形式", de: "Nachrichtenformat" },
    "JSON (structured)": { zh: "JSON（结构化，便于程序处理）", "zh-TW": "JSON（結構化，便於程式處理）", ja: "JSON（構造化・プログラム向け）", de: "JSON (strukturiert)" },
    "Text (readable everywhere)": { zh: "文本（随处可读）", "zh-TW": "文字（隨處可讀）", ja: "テキスト（どこでも読める）", de: "Text (überall lesbar)" },
    "Save": { zh: "保存", "zh-TW": "儲存", ja: "保存", de: "Speichern" },
    "Saved": { zh: "已保存", "zh-TW": "已儲存", ja: "保存しました", de: "Gespeichert" },
    "Unsaved changes": { zh: "有未保存的更改", "zh-TW": "有未儲存的變更", ja: "未保存の変更があります", de: "Ungespeicherte Änderungen" },
    "Could not save": { zh: "保存失败", "zh-TW": "儲存失敗", ja: "保存できませんでした", de: "Speichern fehlgeschlagen" },
    "Could not read the settings": { zh: "读取设置失败", "zh-TW": "讀取設定失敗", ja: "設定を読み込めませんでした", de: "Einstellungen nicht lesbar" },
    "Topic": { zh: "主题", "zh-TW": "主題", ja: "トピック", de: "Topic" },
    "Server": { zh: "服务器", "zh-TW": "伺服器", ja: "サーバー", de: "Server" },
    "Token": { zh: "令牌", "zh-TW": "權杖", ja: "トークン", de: "Token" },
    "Key": { zh: "密钥", "zh-TW": "金鑰", ja: "キー", de: "Schlüssel" },
    "Secret": { zh: "签名密钥", "zh-TW": "簽名金鑰", ja: "署名シークレット", de: "Secret" },
    "Group": { zh: "分组", "zh-TW": "群組", ja: "グループ", de: "Gruppe" },
    "Sound": { zh: "铃声", "zh-TW": "鈴聲", ja: "サウンド", de: "Ton" },
    "Priority": { zh: "优先级", "zh-TW": "優先順序", ja: "優先度", de: "Priorität" },
    "Chat ID": { zh: "聊天 ID", "zh-TW": "聊天 ID", ja: "チャット ID", de: "Chat-ID" },
    "Webhook URL": { zh: "Webhook 地址", "zh-TW": "Webhook 位址", ja: "Webhook URL", de: "Webhook-URL" },
    "Custom webhook": { zh: "自定义 webhook", "zh-TW": "自訂 webhook", ja: "カスタム webhook", de: "Eigener Webhook" },
    "Server酱": { ja: "Server酱", de: "Server酱" },
    "Feishu": { zh: "飞书", "zh-TW": "飛書", ja: "Feishu", de: "Feishu" },
    "DingTalk": { zh: "钉钉", "zh-TW": "釘釘", ja: "DingTalk", de: "DingTalk" },
    "WeCom": { zh: "企业微信", "zh-TW": "企業微信", ja: "WeCom", de: "WeCom" },
    "Logs (troubleshooting)": { zh: "运行日志（排查问题）", "zh-TW": "執行日誌（排查問題）", ja: "ログ（トラブルシューティング）", de: "Protokoll (Fehlersuche)" },
    "The latest 500 log entries are kept in memory for troubleshooting and cleared when the plugin restarts.": { zh: "内存中保留最近 500 条日志用于排查问题，插件重启后清空。", "zh-TW": "記憶體中保留最近 500 筆日誌用於排查問題，外掛重新啟動後清空。", ja: "最新 500 件のログをメモリに保持します（プラグイン再起動で消去）。", de: "Die letzten 500 Protokolleinträge bleiben zum Debuggen im Speicher und werden beim Neustart gelöscht." },
    "All levels": { zh: "全部级别", "zh-TW": "全部層級", ja: "すべてのレベル", de: "Alle Stufen" },
    "Info": { zh: "信息", "zh-TW": "資訊", ja: "情報", de: "Info" },
    "Warn": { zh: "警告", "zh-TW": "警告", ja: "警告", de: "Warnung" },
    "Error": { zh: "错误", "zh-TW": "錯誤", ja: "エラー", de: "Fehler" },
    "Log service unavailable": { zh: "日志服务不可用", "zh-TW": "日誌服務無法使用", ja: "ログサービスに接続できません", de: "Protokolldienst nicht erreichbar" },
    "No log entries yet": { zh: "暂无日志", "zh-TW": "尚無日誌", ja: "ログはまだありません", de: "Noch keine Einträge" },
    "Entries": { zh: "条数", "zh-TW": "筆數", ja: "件数", de: "Einträge" },
    "Last activity": { zh: "最近活动", "zh-TW": "最近活動", ja: "最終更新", de: "Letzte Aktivität" },
    "Sending in flight": { zh: "发送中", "zh-TW": "發送中", ja: "送信中", de: "Wird gesendet" },
    "Sent": { zh: "成功", "zh-TW": "成功", ja: "成功", de: "Gesendet" },
    "Failed": { zh: "失败", "zh-TW": "失敗", ja: "失敗", de: "Fehlgeschlagen" },
    "Copy logs": { zh: "复制日志", "zh-TW": "複製日誌", ja: "ログをコピー", de: "Protokoll kopieren" },
    "Clear logs": { zh: "清空日志", "zh-TW": "清空日誌", ja: "ログを消去", de: "Protokoll leeren" },
    "Copied": { zh: "已复制", "zh-TW": "已複製", ja: "コピーしました", de: "Kopiert" },
    "Could not copy": { zh: "复制失败", "zh-TW": "複製失敗", ja: "コピーできませんでした", de: "Kopieren fehlgeschlagen" },
    "Cleared": { zh: "已清空", "zh-TW": "已清空", ja: "消去しました", de: "Geleert" }
  }
  var lang = "en"
  var listeners = []
  function t(s) { var e = T[s]; return (e && e[lang]) || s }
  function apply(theme) {
    var l = theme && theme.lang
    lang = l === "zh" || l === "zh-TW" || l === "ja" || l === "de" ? l : "en"
    document.documentElement.lang = lang
    document.title = t("Notify")
    listeners.forEach(function (f) { f() })
  }
  window.NotifyI18n = { t: t, onChange: function (f) { listeners.push(f) } }
  var m = window.magpie
  if (m) {
    apply(m.theme)
    if (m.ready) m.ready.then(apply).catch(function () {})
    if (m.onTheme) m.onTheme(apply)
  }
})()
