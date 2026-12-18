# 常见错误与修复

按出现频率排序。左列是症状（`validate_card.py` 会怎么报），右列是修法。

## 1. 根节点写了 `elements`

```
ERROR $.elements: 2.0 下 elements 必须放在 body 内
```

2.0 把正文包进了 `body`。把 `"elements": []` 移到 `"body": {"elements": []}` 里；如果原来有 `"body"` 以外的其它内容，一并搬进去。

## 2. 照抄 1.0 的 `note` / `action` 组件

```
ERROR $.body.elements[0]: `note` 组件已废弃
```

- 备注 → `div` 配 `text_size: "notation"`、`text_color: "grey"`，必要时加 `icon`
- 交互模块 → `button`，多个次要操作收进 `overflow`；间距用容器的 `horizontal_spacing` / `vertical_spacing` 调

## 3. 未知属性

```
WARN $.body.elements[1]: 未知属性 `flex_modes`
```

2.0 对未声明属性**直接报错**（1.0 是静默忽略），所以拼写错误会整张卡片失败。注意几个高频混淆：

| 写错的 | 正确的 | 归属 |
|---|---|---|
| `flex_modes` | `flex_mode` | `column_set` |
| `background_style` | `background_color` | `collapsible_panel`（用 `_color` 而非 `_style`） |
| `text_align` | `align` 不存在，就是 `text_align` | `div` 的 `text` 内 |
| `content` | 纯文本组件需要 `text.content`；`markdown` 才直接有 `content` | — |
| `columns` 里直接放 `elements` | `column` 才有 `elements` | `column_set` |

## 4. 间距格式不合规

```
ERROR $.body.elements[0].margin: 间距只接受 px 数值或 small/medium/large/extra_large
```

间距值只能是：单值 `"8px"`、双值 `"4px 0"`、四值 `"4px 0 4px 0"`，或枚举 `small`/`medium`/`large`/`extra_large`。
`margin` 允许负值（范围 -99~99），`padding` 只允许 0~99 —— 用负的 `padding` 会是错误。

## 5. 图片直接写 URL

```
WARN $.body.elements[2]: img_key `https://...` 通常以 img_ 开头
```

卡片只能引用 `image_key`。先上传：

```bash
.ci/feishu_cli/feishu.sh image ./chart.png   # → img_v3_0238_xxx
```

再把返回的 key 填进 `"img_key"`。视频/音频同理，走 `im/v1/files` 上传拿 `file_key`。

## 6. 表格放进容器

```
ERROR $.body.elements[3].columns[0].elements[0]: 表格只能作为 body 的直接子元素
```

表格是特殊组件：不能内嵌在 `column`、`collapsible_panel`、`interactive_container`、`form` 里。需要"分栏里放表格"时，把表格提到 `body.elements` 顶层，用 `column_set` 只排非表格内容。

## 7. 表单缺 name / 缺提交按钮

```
ERROR $.body.elements[4]: 表单容器需要 name
ERROR $.body.elements[4]: 表单容器内必须至少有一个 form_action_type=submit 的按钮
```

`form` 必须有 `name`；表单内**每个**交互组件（input / button / select…）也必须有 `name`——回调靠它区分字段。至少一个按钮 `"form_action_type": "submit"`，重置按钮用 `"reset"`。

## 8. element_id 重复或格式不对

```
ERROR $.body.elements[6]: element_id `same` 与 ... 重复，卡片内必须全局唯一
```

`element_id` 全卡唯一、字母开头、只含字母数字下划线、≤20 字符。流式更新和组件级接口要靠它定位，重复会让更新打到错误的组件。

## 9. 音视频卡片忘关转发

```
ERROR $.config.enable_forward: 含音频/视频的卡片必须设置 enable_forward=false
```

含 `audio` / `video` 的卡片必须在 `config` 里写 `"enable_forward": false`，否则发送直接失败。

## 10. 超过 30KB

```
-- 41230 bytes (im/v1/messages 上限 30720 ...)
```

`im/v1/messages` 的 `content` 上限 30720 字节。常见原因：把整份 changelog 或完整文件列表平铺进正文。

- 长内容放进 `collapsible_panel`（折叠不减少字节数，但能减少视觉负担）
- 真正超限时走 CardKit 卡片实体（`feishu.sh card --file` 已封装），上限 3MB
- 更彻底的做法：把明细放到云文档/构建产物，卡片只放摘要 + 跳转按钮

## 11. `div` 的 `text_color` 对富文本无效

`text.text_color` 只在 `text.tag == "plain_text"` 时生效。要在富文本里染色，改用 `markdown` 组件：

```json
{"tag": "markdown", "content": "编译<font color='red'>失败</font>"}
```

## 12. 后缀标签超过 3 个

```
WARN $.header.text_tag_list: 最多展示 3 个后缀标签
```

`header.text_tag_list` 最多 3 个，多出来的不会显示。需要更多信息时，把次要标签移进正文。

## 13. 图标 token 是编的

```
ERROR $.header.icon: 图标 token `memory_outlined` 不在官方图标库中，相近的有：member_outlined / more_outlined / meego_outlined
```

图标名看着合理不代表存在（`memory_outlined`、`error_outlined`、`link_outlined` 都不存在）。不要凭语义拼，去 `references/icons.md` 挑，或者 `rg "chart" references/icon-tokens.txt` 搜关键词。校验脚本会对照完整清单并给出相近候选。