---
name: feishu-card
description: 创建、修改和发送飞书（Lark）卡片 JSON 2.0。只要任务涉及飞书交互卡片、消息卡片、卡片 JSON、卡片模板、通知卡片、审批/告警卡片、带按钮或表单的卡片，或者要调整卡片布局、配色、图表、表格、图片和按钮，就必须使用本 skill。用户提到「飞书卡片」「Lark card」「card json」「msg_type=interactive」「发个卡片到群里」等说法时同样适用，即使用户没有明确说「卡片 JSON 2.0」。本 skill 与具体 agent 无关，Claude Code、Codex、OpenCode 等支持 Agent Skills 的助手都按同一份流程和脚本执行。
---

# 飞书卡片 JSON 2.0

卡片本质是一份 JSON 文档：`header` 决定标题条，`body.elements` 是一列组件。飞书 2.0 对**不支持的属性直接报错**（不像 1.0 那样忽略），所以字段拼写、枚举值、组件嵌套关系一旦写错，整张卡片发送失败。工作流程应当围绕这一点：先确定骨架，再逐个组件填充，最后跑离线校验，再发送。

## 先确认三件事

动手前先判断清楚，否则容易白写：

1. **卡片发到哪里**——群聊用 `chat_id`，单聊用 `open_id`/`user_id`；由发送方决定，不影响 JSON。
2. **会不会超过 30KB**——`im/v1/messages` 的 `content` 上限是 30720 字节。卡片 JSON 超过就走 CardKit 卡片实体（上限 3MB），本工程的 `.ci/feishu_cli` 已经封装好了两步投递。贴长日志、长 changelog 前先估一下体积。
3. **有没有图片/视频/音频**——这些组件只认 `image_key` / `file_key`，必须先调上传接口拿到 key，**不能直接写 URL 或本地路径**。

## 卡片骨架

最小可用卡片：

```json
{
  "schema": "2.0",
  "header": {
    "title": {"tag": "plain_text", "content": "发布构建 v0.1.0"},
    "subtitle": {"tag": "plain_text", "content": "2026-11-13 11:02"},
    "template": "green",
    "icon": {"tag": "standard_icon", "token": "done_outlined", "color": "green"}
  },
  "body": {
    "padding": "12px",
    "vertical_spacing": "8px",
    "elements": [
      {"tag": "div", "text": {"tag": "plain_text", "content": "构建通过"}}
    ]
  }
}
```

- `schema` 必须显式为 `"2.0"`，不写默认按 1.0 解析，结构会不兼容。
- 组件只能放在 `body.elements` 里（1.0 的根级 `elements` 在 2.0 会被拒绝）。
- `config` 可选。`update_multi` 只能是 `true`；`width_mode` 取 `default`（600px）/ `compact`（400px）/ `fill`（撑满窗口）。
- 整卡上限 200 个元素/组件；表格最多 5 个；表格只能作为 `body` 的直接子元素。

## 组件选择

先按需求挑 `tag`，再去看对应参考文件确认字段：

| 需求 | tag | 参考 |
|---|---|---|
| 标题条、副标题、角标 | `header` | `upstream/title.md` |
| 一行普通文字、键值对 | `div` | `upstream/div-plain-text.md` |
| 带格式的长文、链接、@人 | `markdown` | `upstream/markdown-rich-text.md` |
| 横向排布（指标行、图文左右） | `column_set` + `column` | `upstream/container-column-set.md` |
| 明细数据 | `table` | `upstream/table.md` |
| 趋势、占比 | `chart` | `upstream/chart.md` |
| 长日志、次要信息折叠 | `collapsible_panel` | `upstream/container-collapsible-panel.md` |
| 跳转按钮 / 回调按钮 | `button` | `upstream/button.md` |
| 收起多个次要操作 | `overflow` | `upstream/overflow.md` |
| 收集用户输入 | `form` + `input` | `upstream/container-form.md` |
| 整块可点击区域 | `interactive_container` | `upstream/container-interactive.md` |
| 图片 / 多图 | `img` / `img_combination` | `upstream/img.md`、`upstream/img-combination.md` |
| 人名牌、多人 | `person` / `person_list` | `upstream/person.md`、`upstream/person-list.md` |
| 分割线 | `hr` | `upstream/hr.md` |

**容器的嵌套规则**：分栏、折叠面板、交互容器、表单可以内嵌除 `form` 和 `table` 外的所有组件；容器最多嵌套 5 层，实际超过 3 层可读性就很差。

## 写卡片时的几个硬约束

这些是最容易踩、且服务端不给出好提示的地方：

- **元素 ID**：`element_id` 全卡唯一，字母开头，只含字母数字下划线，≤20 字符。用于流式更新和组件级接口。
- **文字颜色 vs 富文本**：`div` 的 `text.text_color` 只对 `plain_text` 生效；`markdown` 里要染色用 `<font color=red>文字</font>`。
- **图片通栏**：2.0 没有 `size=stretch_without_padding`，要通栏就写 `"margin": "0 -12px"`。
- **表格内嵌**：表格不能放进任何容器里，只能挂在 `body.elements` 下。
- **表单**：容器必须有 `name`；里面每个交互组件都必须有 `name`；至少一个按钮带 `"form_action_type": "submit"`。
- **音视频**：卡片 `config` 里必须 `"enable_forward": false`，否则发送失败。
- **过期字段**：`note`、`action` 两个 tag 在 2.0 已移除（用 `div` 配 `notation` 字号 + `grey` 颜色替代备注，用 `button`/`overflow` 替代交互模块）。

## 配色与图标

状态色是有含义的，别拿颜色单纯做装饰：成功用 `green`，警告用 `orange`，失败用 `red`，失效/次要信息用 `grey`，主操作和信息用 `blue`。`header.template` 与正文强调色最好同色系，否则卡片会显得杂乱。详见 `references/colors.md`。

图标 token 必须真实存在，写错会导致发送失败。常用图标见 `references/icons.md`（已核对），冷门图标在 `references/icon-tokens.txt` 里搜关键词。实在拿不准就先用一个通用线性图标（`info_outlined`、`warning_outlined`），校验脚本会对照这份清单给出拼写相近的候选。线性图标（`_outlined`）可以染任何颜色，是最稳妥的默认选择；彩色图标（`_colorful`）不能染色。

## 校验与发送

**写完一定要先校验。** 校验脚本不需要联网，能提前抓出字段拼错、枚举写错、嵌套违规、体积超标等问题。它和 skill 放在一起，与哪个 agent 加载本 skill 无关：

```bash
python3 .agents/skills/feishu-card/scripts/validate_card.py card.json
# 或者用任一软链接入口，效果相同
python3 .claude/skills/feishu-card/scripts/validate_card.py card.json
python3 .codex/skills/feishu-card/scripts/validate_card.py card.json
```

它会输出每条问题的 JSON 路径（如 `$.body.elements[2]: 未知属性 'flex_modes'`），改起来很直接。加上 `--strict` 可把警告也当成失败。

发送用本工程封装好的 CLI（凭据读 `.env` 里的 `FEISHU_APP_ID` / `FEISHU_APP_SECRET`）：

```bash
# 发到群聊；卡片 JSON 放文件或从 stdin 传入
.ci/feishu_cli/feishu.sh card --file card.json --chat-id oc_xxx

# 图必须先上传拿 key，再把 key 写进 img 组件
.ci/feishu_cli/feishu.sh image ./chart.png        # 输出 img_v3_xxx

# 重跑同一条通知时传稳定的 dedup-key，飞书按 uuid 去重，群里不会出现两条
.ci/feishu_cli/feishu.sh card --file card.json --chat-id oc_xxx --dedup-key "$(git rev-parse HEAD)"
```

`CardClient.create` 在超过 30720 字节时会直接拒绝——需要更大就走卡片实体（`--file` 路径已经处理），别手工截断 JSON。

## 本工程已有的卡片代码

写 CI 通知类卡片之前先看 `.ci/ci_cards/ci_cards/`，复用比重新拼 JSON 更省事，风格也更统一：

- `components.py` — 组件构造器（`plain_text` / `markdown` / `image` / `button` / `panel` / `header` / `metric_column`）
- `layout.py` — 整卡组装入口 `build_card`
- `style.py` — `(kind, status)` → 配色/图标/标签的语义表
- `sections.py` / `charts.py` / `changes.py` — 表格、图表、变更统计的具体块

只想改文案或配色时，优先改这些函数，而不是事后用脚本改生成的 JSON。

## 参考文件

`references/README.md` 是索引，按「要查什么」组织。原则是按需读取：要写表格就只读 `upstream/table.md`，不要一次性把 20 多份文档全读进来。`references/upstream/` 下是飞书官方文档的清洗版，字段表和示例代码都保留了。