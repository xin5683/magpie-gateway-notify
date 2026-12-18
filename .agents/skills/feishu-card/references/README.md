# 参考文件索引

上游原文已清洗（去掉飞书 CDN 图片和跨站链接），按"写卡片时需要查什么"来分。**不要一次性全读**——按当前要构建的组件取对应文件。

## 结构与通用

| 文件 | 何时读 |
|---|---|
| `upstream/card-json-v2-structure.md` | 顶层 `schema` / `config` / `card_link` / `header` / `body` 的完整定义，以及生成卡片前确认整体骨架 |
| `upstream/component-overview.md` | 忘了某个能力由哪个 `tag` 提供，或不确定某组件能否内嵌（一张表看清） |

## 展示类

| 文件 | tag |
|---|---|
| `upstream/title.md` | `header`（卡片标题、副标题、后缀标签、标题图标与配色） |
| `upstream/div-plain-text.md` | `div`（普通文本、字号、颜色、对齐、`fields` 双列键值、前缀图标） |
| `upstream/markdown-rich-text.md` | `markdown`（富文本，支持 CommonMark + `<at>` `<font>` `<person>` 等） |
| `upstream/img.md` | `img`（`scale_type` / `size` / 圆角 / hover 说明） |
| `upstream/img-combination.md` | `img_combination`（双图、三图、等分多列混排） |
| `upstream/hr.md` | `hr`（分割线） |
| `upstream/table.md` | `table`（列定义 + `data_type` + 行数据，含数字/日期格式） |
| `upstream/chart.md` | `chart`（VChart 定义，13 种图表各自的模板与示例数据） |
| `upstream/person.md` | `person`（单人名牌） |
| `upstream/person-list.md` | `person_list`（多人头像列表） |
| `upstream/video.md` | `video`（需要 `file_key`；卡片必须 `enable_forward=false`） |
| `upstream/audio.md` | `audio`（需要 `file_key`；同样要求 `enable_forward=false`） |

## 容器类

| 文件 | tag |
|---|---|
| `upstream/container-column-set.md` | `column_set` + `column`（横向分栏，`width` / `weight` / `flex_mode` 是排版主力） |
| `upstream/container-collapsible-panel.md` | `collapsible_panel`（折叠次要信息，如长日志） |
| `upstream/container-form.md` | `form`（表单收集，提交/重置按钮、必填校验、回调结构） |
| `upstream/container-interactive.md` | `interactive_container`（可点击区域，整块卡片式跳转） |

## 交互类

| 文件 | tag |
|---|---|
| `upstream/button.md` | `button`（`type` 九种样式、`behaviors` 跳转/回调、二次确认） |
| `upstream/input.md` | `input`（单行/多行文本、`label`、表单内 `name`/`required`） |
| `upstream/overflow.md` | `overflow`（折叠按钮组，多个次要操作收进一个菜单） |

## 枚举速查

| 文件 | 内容 |
|---|---|
| `colors.md` | 颜色枚举 + 深浅档 + RGBA 自定义色 + 语义建议 |
| `icons.md` | 按场景挑选的常用图标 token（已核对存在） |
| `icon-tokens.txt` | 全部 1151 个图标 token，按线性/面性分组 |

## 本工程现成实现

写 CI 通知类卡片前，先看 `.ci/ci_cards/ci_cards/`：`components.py` 是组件构造器，`layout.py` 是整卡组装，`style.py` 是语义配色表，`sections.py` / `charts.py` 是表格与图表块。直接复用这些比重新拼 JSON 更省事，也更贴合本仓库的视觉风格。