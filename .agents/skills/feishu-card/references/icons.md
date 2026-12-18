# 常用图标速查

`icon` 字段的完整写法：

```json
"icon": {"tag": "standard_icon", "token": "done_outlined", "color": "green"}
```

`color` 省略时随主题；`token` 必须以图标库里真实存在的名字为准，写错整张卡片会被拒绝。下面是从官方图标库里按场景挑出的常用项，**每一个都核对过确实存在**。找不到合适的时，去 `references/icon-tokens.txt` 搜关键词。

`_outlined` 是线性图标，可染任何颜色、信息密度高，是最稳妥的默认选择；`_filled` 是实心图标，视觉重量大，适合强调；`_colorful` 是彩色图标，**不能被 `color` 染色**。

## 状态

| 含义 | token |
|---|---|
| 成功 / 完成 | `done_outlined` |
| 检查通过（对勾） | `check_outlined` |
| 警告 | `warning_outlined` |
| 错误 / 需注意 | `error-hollow_filled` |
| 失败兜底 | `loadfail_filled` |
| 进行中 / 加载 | `loading_outlined` |
| 关闭 / 静默 | `alerts-off_outlined` |
| 禁止 / 阻断 | `ban_outlined` |

## CI 与构建

| 含义 | token |
|---|---|
| 提交 / 代码 | `code_outlined` |
| 合并请求 | `approval_outlined` |
| 版本 / 发布标签 | `tag_outlined` |
| 构建产物 | `file-link-sheet_outlined` |
| 上传 | `uploadfile_outlined` |
| 下载 | `download_outlined` |
| 导出 | `export_outlined` |
| 导入 | `import_outlined` |
| 重试 / 刷新 | `refresh_outlined` |
| 定时 / 计划 | `sent-scheduled_outlined` |

## 指标与数据

| 含义 | token |
|---|---|
| 数量 / 清单 | `list-check_outlined` |
| 明细表 | `data-sheet_outlined` |
| 图表 | `insert-chart_outlined` |
| 占比 / 环图 | `sheet-pie_outlined` |
| 文件数量 | `doc-checklist_outlined` |
| 耗时 / 时间 | `time_outlined` |
| 日期 | `calendar-31_outlined` |
| 尺寸 / 大小 | `customize-size_outlined` |
| 统计 | `sheet-bar_outlined` |

## 文件与云盘

| 含义 | token |
|---|---|
| 文档 | `doc_outlined` |
| 表格文件 | `file-link-sheet_outlined` |
| 附件 | `attachment_outlined` |
| 文件夹 | `folder_outlined` |
| 新建文件夹 | `folder-add_outlined` |
| 图片 | `image_outlined` |
| 视频 | `file-link-video_outlined` |
| 音频 | `file-link-audio_outlined` |
| 外部链接 | `external_outlined` |
| 复制链接 | `link-copy_outlined` |

## 人员与沟通

| 含义 | token |
|---|---|
| 人员 | `member_outlined` |
| 新增人员 | `member-add_outlined` |
| 会话 / 群聊 | `chat_outlined` |
| 通知 | `bell_outlined` |
| 邮件 | `mail_outlined` |
| 评论 | `add-comment_outlined` |
| 回复 | `reply-cn_outlined` |
| 发送 | `send_outlined` |
| 消息 | `chatbox_outlined` |

## 操作

| 含义 | token |
|---|---|
| 编辑 | `edit_outlined` |
| 删除 | `delete_outlined` |
| 分享 | `share_outlined` |
| 搜索 | `search_outlined` |
| 筛选 | `filter_outlined` |
| 设置 | `setting_outlined` |
| 更多 | `more_outlined` |
| 关闭 | `close_outlined` |
| 展开 | `expand-down_outlined` |
| 链接跳转 | `arrow_outlined` |
| 点赞 / 通过 | `thumbsup_outlined` |

## 应用与其它

| 含义 | token |
|---|---|
| 应用 | `app_outlined` |
| 机器人 / 自动化 | `robot_outlined` |
| 卡片本身 | `msgcard-rectangle_outlined` |
| 安全 / 权限 | `safe_outlined` |
| 锁 / 受保护 | `link-lock_outlined` |
| 标记 / 旗标 | `flag_outlined` |
| 礼物 / 奖励 | `gift_outlined` |
| 会议 | `call-video_outlined` |
| 相机 | `camera_outlined` |
| 麦克风 | `mic_outlined` |
| 笔记 | `mindnote_outlined` |