# 颜色枚举速查

卡片里所有 `text_color` / `color` / `background_style` / `border.color` 等字段都接受这些名字。
带数字后缀的是同色系深浅档（`blue-100` 更浅、`blue-900` 更深），需要细微层次时再用。

| 枚举值 | 色系 | 浅色主题 | 深色主题 |
|---|---|---|---|
| `bg-white` | / | N00/#ffffff | N50/#1A1A1A |
| `white` | / | / | / |
| `blue` | 蓝 | #1456F0 | #75A4FF |
| `carmine` | 粉 | #B82879 | #ED77BA |
| `green` | 绿 | #1A7526 | #51BA43 |
| `indigo` | 靛蓝 | #4752E6 | #9499F7 |
| `lime` | 柠檬绿 | #5C6D08 | #93AF04 |
| `grey` | 中性色-neutral | #646a73 | #a6a6a6 |
| `orange` | 橙 | #A44904 | #F3871B |
| `purple` | 紫 | #7A35F0 | #B88FFE |
| `red` | 红 | #C02A26 | #F6827E |
| `sunflower` | 向日葵黄 | #8F7C00 | #F5DF36 |
| `turquoise` | 青 | #067062 | #1AB7A1 |
| `violet` | 紫红 | #A630A6 | #E17FE1 |
| `wathet` | 天蓝 | #076A94 | #25B2E5 |
| `yellow` | 黄 | #865B03 | #FBCB46 |

## 深浅档

| 色系 | 可用档位 |
|---|---|
| blue | `blue-50`, `blue-100`, `blue-200`, `blue-300`, `blue-350`, `blue-400`, `blue-500`, `blue-600`, `blue-700`, `blue-800`, `blue-900` |
| carmine | `carmine-50`, `carmine-100`, `carmine-200`, `carmine-300`, `carmine-350`, `carmine-400`, `carmine-500`, `carmine-600`, `carmine-700`, `carmine-800`, `carmine-900` |
| green | `green-50`, `green-100`, `green-200`, `green-300`, `green-350`, `green-400`, `green-500`, `green-600`, `green-700`, `green-800`, `green-900` |
| grey | `grey-00`, `grey-50`, `grey-100`, `grey-200`, `grey-300`, `grey-350`, `grey-400`, `grey-500`, `grey-600`, `grey-650`, `grey-700`, `grey-800`, `grey-900`, `grey-950`, `grey-1000` |
| indigo | `indigo-50`, `indigo-100`, `indigo-200`, `indigo-300`, `indigo-350`, `indigo-400`, `indigo-500`, `indigo-600`, `indigo-700`, `indigo-800`, `indigo-900` |
| lime | `lime-50`, `lime-100`, `lime-200`, `lime-300`, `lime-350`, `lime-400`, `lime-500`, `lime-600`, `lime-700`, `lime-800`, `lime-900` |
| orange | `orange-50`, `orange-100`, `orange-200`, `orange-300`, `orange-350`, `orange-400`, `orange-500`, `orange-600`, `orange-700`, `orange-800`, `orange-900` |
| purple | `purple-50`, `purple-100`, `purple-200`, `purple-300`, `purple-350`, `purple-400`, `purple-500`, `purple-600`, `purple-700`, `purple-800`, `purple-900` |
| red | `red-50`, `red-100`, `red-200`, `red-300`, `red-350`, `red-400`, `red-500`, `red-600`, `red-700`, `red-800`, `red-900` |
| sunflower | `sunflower-50`, `sunflower-100`, `sunflower-200`, `sunflower-300`, `sunflower-350`, `sunflower-400`, `sunflower-500`, `sunflower-600`, `sunflower-700`, `sunflower-800`, `sunflower-900` |
| turquoise | `turquoise-50`, `turquoise-100`, `turquoise-200`, `turquoise-300`, `turquoise-350`, `turquoise-400`, `turquoise-500`, `turquoise-600`, `turquoise-700`, `turquoise-800`, `turquoise-900` |
| violet | `violet-50`, `violet-100`, `violet-200`, `violet-300`, `violet-350`, `violet-400`, `violet-500`, `violet-600`, `violet-700`, `violet-800`, `violet-900` |
| wathet | `wathet-50`, `wathet-100`, `wathet-200`, `wathet-300`, `wathet-350`, `wathet-400`, `wathet-500`, `wathet-600`, `wathet-700`, `wathet-800`, `wathet-900` |
| yellow | `yellow-50`, `yellow-100`, `yellow-200`, `yellow-300`, `yellow-350`, `yellow-400`, `yellow-500`, `yellow-600`, `yellow-700`, `yellow-800`, `yellow-900` |

## RGBA 自定义颜色

在 `config.style.color` 里声明自定义色名，浅色/深色主题各给一个值：

```json
{"config": {"style": {"color": {
  "my-green": {"light_mode": "rgba(26,117,38,0.9)", "dark_mode": "rgba(81,186,67,0.9)"}
}}}}
```

然后在组件里直接用 `"text_color": "my-green"` 或 `"background_style": "my-green"`。

## 语义建议

| 场景 | 推荐 |
|---|---|
| 成功 / 完成 | `green` |
| 警告 / 需注意 | `orange` 或 `yellow` |
| 失败 / 错误 / 阻断 | `red` |
| 失效 / 次要信息 | `grey` |
| 主操作 / 信息 | `blue` |
| 标题装饰（非状态） | `violet` / `indigo` / `turquoise` |

状态色只表达状态，别用配色区分不相关的类别 —— 同一张卡片里混多种色相会让状态失去信号。
