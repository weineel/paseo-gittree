# GitTree 面板和 Paseo 入口的语言来源

此决策已由 [ADR 0004](./0004-follow-paseo-language.md) 取代。

GitTree 面板和独立 Diff 继续使用按 daemon 保存的插件语言，保留已有用户的选择。Paseo 标签页、命令入口和市场资料使用 Paseo 应用语言，这些入口由宿主渲染，Paseo 0.18.2 的翻译接口按应用语言解析标题。在 Paseo 使用英文而某个 daemon 的 GitTree 使用简体中文时，用户会从英文命令入口打开中文面板。[国际化设计](../design/internationalization.md) · [Paseo 0.18.2 翻译实现](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/translations.tsx#L44-L110)
