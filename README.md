<p align="center">
  <img src="doc/assets/readme/cover.jpg" width="100%" alt="AIbrowse 品牌插画，放大镜下的外文报刊与地球">
</p>

<h1 align="center">AIbrowse · AI 信息浏览器</h1>

<p align="center">
  <strong>把外文读成双语，把结论查回原文。</strong><br>
  在同一个 Windows 浏览器里，读网页、问 AI、比较来源，持续关注在变的那几行字。
</p>

<p align="center">
  <a href="https://github.com/Molotov0cocktail/AIbrowse/releases/download/v0.1.21/AIbrowse-0.1.21-win-x64-internal.exe"><img src="doc/assets/readme/windows.svg" width="300" alt="下载 AIbrowse 0.1.21 Windows x64 EXE 安装器"></a>
</p>

<p align="center">
  <strong>v0.1.21 公开预览</strong> ·
  <a href="https://github.com/Molotov0cocktail/AIbrowse/releases/tag/v0.1.21">版本亮点与文件校验</a> ·
  <a href="#安装与第一次使用">安装与第一次使用</a> ·
  <a href="https://github.com/Molotov0cocktail/AIbrowse/issues">反馈问题</a>
</p>

## 一份英文公告，两种读法

“图书馆晚上九点关门”少了一个重要细节：**只有周二延长开放**。在网页工具栏点 **翻译**，确认本次发送范围，简体中文就排在对应原段落下方。读到时间、数字或例外条款时，抬眼就能核对原句。

<table>
  <tr>
    <th width="50%">原文 · 按网页原貌阅读</th>
    <th width="50%">双语 · 逐段对照限定条件</th>
  </tr>
  <tr>
    <td valign="top"><a href="doc/assets/readme/original.png"><img src="doc/assets/readme/original.png" alt="英文公告，阅览室从三月起每周二延长开放，周末照常"></a></td>
    <td valign="top"><a href="doc/assets/readme/bilingual.png"><img src="doc/assets/readme/bilingual.png" alt="相同公告的双语视图，每段英文下方保留对应中文译文"></a></td>
  </tr>
</table>

<sub>示例公告与译文为演示内容。右图由 0.1.21 的页内排版代码在 Chromium 中渲染。点击图片可放大。</sub>

再点一次 **翻译** 即可还原原文。只想弄懂一句，可以选中文字翻译；想连贯地读中文，可在 **翻译设置** 里选 **仅译文**。长文向下滚动后，还可以单独翻译新加载的正文。

## 读完这一页，还能接着做什么？

<table>
  <tr>
    <td width="33%" valign="top"><h3>就这页追问</h3><p>在 <strong>AI</strong> 侧栏问「哪些日期例外？把公告里的原句找给我」。AI 在提问时读取当前标签页，你可以边看回答边核对网页。</p></td>
    <td width="33%" valign="top"><h3>把说法查清</h3><p>将公告和常用资料存为<strong>信源</strong>。在<strong>研究</strong>中比较官网通知与其他来源，展开一条结论，查看它引用的段落和出处。</p></td>
    <td width="33%" valign="top"><h3>跟住后续修订</h3><p>把开放时间所在的区域加入<strong>监控</strong>。下次更新时，对照变更前后的文字。跟踪一组公告时，也可以订阅其 RSS。</p></td>
  </tr>
</table>

**让 AI 帮忙整理资料。** 收藏的页面多了，可以提出「把这些开放时间公告归入同一组」。先看 AI 准备改动哪些信源，再决定是否确认；保存后仍可撤销。

## 安装与第一次使用

| 第一步 | 怎么做 |
| --- | --- |
| **安装到 Windows** | 下载 Windows x64 的 EXE 安装器，运行并确认管理员提示。本版为未签名预览版。从旧版升级时，先退出 AIbrowse，再运行新版 EXE。[下载安装器](https://github.com/Molotov0cocktail/AIbrowse/releases/download/v0.1.21/AIbrowse-0.1.21-win-x64-internal.exe) |
| **连接自己的模型** | 在设置里填写兼容的模型服务地址、模型名称和 API Key，然后确认发送目标。 |
| **试读一篇文章** | 打开一篇外文网页，点 **翻译** 读第一段，再在 **AI** 侧栏问「哪一句最能支持作者的结论？」 |

<details>
<summary><strong>资料保存在哪里？</strong></summary>

信源、研究结果和监控记录保存在本机，业务数据库为本地明文。持久保存的 API Key 由 Windows 为当前用户加密。使用在线模型时，问题和所需上下文会发送给你设置的服务。网页翻译会先显示本次发送目标和文字范围。

</details>

<details>
<summary><strong>关闭窗口后，监控还会继续吗？</strong></summary>

在 **设置 → 常规** 开启托盘运行，关闭窗口后，应用将继续按计划检查。选择「退出 AIbrowse」或关闭电脑后，检查随之停止。

</details>

<details>
<summary><strong>升级选 EXE 还是 MSI？</strong></summary>

优先选 EXE。0.1.20 到 0.1.21 已在同一台 Windows 电脑上完成 EXE 升级并核对数据。直接用 MSI 升级旧版曾出现错误 1603。安装包、SHA-256 和具体适用范围见[预发布说明](https://github.com/Molotov0cocktail/AIbrowse/releases/tag/v0.1.21)。

</details>

[版本记录](https://github.com/Molotov0cocktail/AIbrowse/releases) · [Gitee 镜像](https://gitee.com/Molotov0coaktail/aibrowse) · [验证范围](doc/tasks/progress.md) · [许可证](LICENSE)
