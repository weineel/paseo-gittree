# GitTree 界面跟随 Paseo 应用语言

## 语言来源

GitTree 使用当前 Paseo 客户端的应用语言。用户选择“跟随系统”时，GitTree 使用 Paseo 解析出的语言。主面板、独立 Diff、标签页和命令入口随客户端切换语言，同一 daemon 上的两个客户端可以各用自己的语言。[ADR 0004](../adr/0004-follow-paseo-language.md)

移除源代码管理选项中的语言选择器及其偏好字段。读取旧设置时忽略保存的 `language`，保留仓库选择、排除目录、树形或列表视图等工作区偏好。此前按 daemon 选择语言的行为见 [ADR 0003](../adr/0003-plugin-and-paseo-language.md)。

## 翻译资源

覆盖 Paseo 0.19.3 提供的全部九种语言，包括阿拉伯语（`ar`）、英语（`en`）、西班牙语（`es`）、法语（`fr`）、日语（`ja`）、韩语（`ko`）、巴西葡萄牙语（`pt-BR`）、俄语（`ru`）和简体中文（`zh-CN`）。移除繁体中文（`zh-TW`）词典及插件清单中的对应条目。“跟随系统”直接使用上述语言的资源。[Paseo 语言清单](https://github.com/getpaseo/paseo/blob/18371323bb4e1293dd39a99349ffbe973b7db441/packages/app/src/i18n/locales.ts#L9-L22)

- 用 `defineTranslations` 登记界面译文。React 组件调用 Paseo 的 `useTranslation`，用返回的 `t` 取译文，用 `locale` 格式化时间、数值和文件大小。注册标签页和命令时继续使用 `message(key)`，由宿主解析标题。[Paseo SDK](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/translations.tsx)
- 主面板、独立 Diff、提交图、菜单、提示、无障碍标签和操作反馈均提供九种译文。操作记录在显示时翻译标题和摘要，Git 或 SSH 的诊断详情保留可复制的原文。
- 插件清单使用英文名称和简介作为默认值，为其余八种语言提供对应条目。README 和市场长介绍沿用各自的发布安排。

## 阿拉伯语界面

阿拉伯语沿用 Paseo 的界面布局。Paseo 0.19.3 切换为阿拉伯语时，文件树与 Diff 继续从左向右排列。阿语提示中出现路径、分支名或提交哈希时，用户应能辨认完整标识并复制其原值。[Paseo 阿拉伯语布局说明](https://github.com/getpaseo/paseo/blob/18371323bb4e1293dd39a99349ffbe973b7db441/docs/i18n.md#L91)

## 验收

1. 对照宿主的九种语言检查界面词典和插件清单。以英文为基准核对文案键和命名占位符，按各语言的复数规则检查数量提示，包含阿拉伯语和俄语的复数形式。
2. 在主面板、独立 Diff 和已有操作记录打开时切换 Paseo 语言，验证标题、按钮、动态计数及已有日志摘要随之更新，已打开的文件和选中仓库保持原位。选择“跟随系统”时，面板与 Paseo 显示同一种语言。
3. 使用曾保存 `language: "zh-TW"` 的 daemon 偏好打开 GitTree，核对界面跟随当前客户端，旧的仓库选择、排除目录和视图仍可读取和保存。源代码管理选项中应已移除语言选择器。
4. 在阿拉伯语界面查看同时包含阿语提示、拉丁字符路径、分支名和提交哈希的内容，检查阅读顺序及复制结果，并核对文件树与 Diff 的排列方向。
