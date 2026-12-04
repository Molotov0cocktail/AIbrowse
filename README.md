<p align="center">
  <img src="doc/assets/readme/cover.jpg" width="100%" alt="AIbrowse 品牌插画，放大镜下的外文报刊与地球">
</p>

<h1 align="center">AIbrowse · AI 信息浏览器</h1>

<p align="center">
  <strong>和 AI 一起读网页，查清出处，跟进变化。</strong><br>
  为经常查资料、做选题、追踪公告的人设计的 Windows 多标签浏览器。
</p>

<p align="center">
  <a href="https://github.com/Molotov0cocktail/AIbrowse/releases/download/v0.2.0/AIbrowse-0.2.0-win-x64-internal.exe"><img src="doc/assets/readme/windows.svg" width="300" alt="下载 AIbrowse 0.2.0 Windows x64 EXE 安装器"></a>
</p>

<p align="center">
  <strong>v0.2.0 公开预览</strong> ·
  <a href="https://github.com/Molotov0cocktail/AIbrowse/releases/tag/v0.2.0">GitHub Release 与安装包</a> ·
  <a href="#安装与第一次使用">安装与第一次使用</a> ·
  <a href="https://github.com/Molotov0cocktail/AIbrowse/issues">反馈问题</a>
</p>

**安装包发布在 GitHub。** 从 Gitee 访问的读者也可以使用上方下载按钮，或进入 [GitHub Releases 列表](https://github.com/Molotov0cocktail/AIbrowse/releases) 选择版本。

## 一次查资料，可以怎样用 AIbrowse？

假设你在写一篇城市夜读指南。馆方说阅览室延时开放，社区帖子却没写清是星期几。你可以从两个标签页开始，一边核对原话，一边整理出处；文章发出后，还能继续留意开放时间的修订。

下面以虚构的海港图书馆为例。图卡演示各项功能的输入和结果，文字与时间均为示例。

<table>
  <tr>
    <td width="50%" valign="top"><h3>同时打开两份资料</h3><img src="doc/assets/readme/browsing.svg" alt="馆方公告和社区指南分别打开，可按分组保存书签"><p>保留官网和社区指南两个标签页，随时切换核对。常去的网址可以分组收藏，昨天关掉的页面也能按标题或网址从历史中找回。</p></td>
    <td width="50%" valign="top"><h3>让 AI 读你正在看的这一页</h3><img src="doc/assets/readme/read-with-ai.svg" alt="询问周三能否夜读，示例回答指出公告只覆盖周二"><p>在 <strong>AI → 对话</strong> 中问「周三晚上也开放吗？」提问时会读取当前网页，回答旁的引用卡能帮你找回当时看的页面。选中一段文字，还可以只围绕那一段追问。</p></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><h3>把查找步骤交给浏览助手</h3><img src="doc/assets/readme/browser-task.svg" alt="任务依次查找、读取公告，修改信源前等待确认"><p>切到 <strong>任务</strong>，让助手查找公告、打开网页、定位相关段落。工具调用列表会显示每一步；需要修改信源时，你可以看过变更内容后允许一次、拒绝，或停止整个任务。</p></td>
    <td width="50%" valign="top"><h3>把常用出处建成信源库</h3><img src="doc/assets/readme/source-library.svg" alt="信源按城市夜读分组，带开放时间标签，分享范围选为仅元数据"><p>用 <strong>信源 → 快速添加当前页</strong> 收录官方公告，加上分组、标签和自己的备注。每条信源都能单独设置与 AI 分享的范围。普通浏览器书签则由你自己管理。</p></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><h3>比较来源，回到证据</h3><img src="doc/assets/readme/research-evidence.svg" alt="两份资料的对照表，只有馆方公告明确写出了星期和时间"><p>在 <strong>研究</strong> 中填入问题和资料网址，也可以使用已保存的信源。查看结果时点「来源」，核对摘录、网址和获取时间。遇到相互矛盾的说法，可以分别查看双方依据；表格结果支持筛选和导出。</p></td>
    <td width="50%" valign="top"><h3>追踪原文后来的修订</h3><img src="doc/assets/readme/watch-changes.svg" alt="监控示例，周二闭馆时间从 21:00 变更为 22:00"><p>在 <strong>监控</strong> 中选择开放时间所在的网页区域，或订阅 RSS。按计划检查后，可以在事件中对照变更前后的值，在摘要中回顾一批更新。开启托盘运行，关窗后也能继续检查。</p></td>
  </tr>
</table>

## 遇到外文，直接在网页上对照

点击 **翻译** 并确认文字范围，简体中文会排在原段落下方。像 “on Tuesdays” 这样的限定词，随时能查回原句。再次点击可恢复原文，也可以只译选区，或在设置中选择 **仅译文**。

<details>
<summary><strong>查看同一份公告的原文与双语排版</strong></summary>

| 原文 | 双语对照 |
| --- | --- |
| [![示例公告英文原文](doc/assets/readme/original.png)](doc/assets/readme/original.png) | [![示例公告逐段双语排版](doc/assets/readme/bilingual.png)](doc/assets/readme/bilingual.png) |

截图使用合成公告和演示译文，由 0.1.21 的页内排版代码在 Chromium 中渲染。0.2.0 沿用这项阅读功能。

</details>

## 安装与第一次使用

| 第一步 | 怎么做 |
| --- | --- |
| **安装到 Windows** | 下载 Windows x64 的 EXE 安装器，运行并确认管理员提示。本版为未签名预览版。从旧版升级时，先退出 AIbrowse，再运行新版 EXE。[下载安装器](https://github.com/Molotov0cocktail/AIbrowse/releases/download/v0.2.0/AIbrowse-0.2.0-win-x64-internal.exe) |
| **连接自己的模型** | 在设置里填写兼容的模型服务地址、模型名称和 API Key，然后确认发送目标。 |
| **开始查资料** | 打开你关心的一份公告，在 **AI** 侧栏问「哪些人受影响？」再把官网存为信源，方便下次比较和跟进。 |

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

优先选 EXE。历史版本曾在同一台 Windows 电脑上完成从 0.1.20 到 0.1.21 的 EXE 升级并核对数据。直接用 MSI 升级旧版曾出现错误 1603。安装包、SHA-256 和具体适用范围见[预发布说明](https://github.com/Molotov0cocktail/AIbrowse/releases/tag/v0.2.0)。

</details>

[版本记录](https://github.com/Molotov0cocktail/AIbrowse/releases) · [Gitee 镜像](https://gitee.com/Molotov0coaktail/aibrowse) · [验证范围](doc/tasks/progress.md) · [许可证](LICENSE)
