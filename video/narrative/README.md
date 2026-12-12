# 《三百九十公里之上》叙事版生成代码

这里收录了《三百九十公里之上-叙事版.mp4》的分镜、配音和合成脚本。成片为 3 分 01 秒的 1080p 横版，包含普通话旁白和嵌入画面的中文字幕。

| 文件 | 用途 |
| --- | --- |
| [build.py](build.py) | 生成入口。调用旁白和分镜脚本，用 FFmpeg 合成 H.264 MP4。 |
| [render.py](render.py) | 分镜、画面排版和图表交互。用 Playwright 读取项目页面，按时间推进镜头并烧录字幕。 |
| [voice.py](voice.py) | 逐句合成普通话旁白，按时间表混音，测量字幕起止时间。 |
| [cues.json](cues.json) | 口播稿、字幕与起止时间，单位为秒。 |
| [requirements.txt](requirements.txt) | 生成环境的 Python 依赖。 |

## 生成视频

在 Git 克隆的仓库根目录运行。脚本默认读取原始叙事版的网页快照，并使用电脑已安装的 Chrome。普通话语音合成需要联网。

```powershell
python -m pip install -r video/narrative/requirements.txt
python video/narrative/build.py
```

成片在 `video/narrative/output/三百九十公里之上-叙事版.mp4`。中间的音频和逐帧画面在临时目录处理。需要用 Playwright 自带浏览器时，先运行 `python -m playwright install chromium`，再给生成命令加 `--browser chromium`。

可以用 `--output` 指定成片路径。原始叙事版使用仓库提交 `9081f71` 的页面与数据。使用 ZIP 下载时，可另外解压这个版本，并用 `--source` 指向解压目录。 [页面与数据版本](https://github.com/waywardming/space-debris-visualization-final-project/tree/9081f71)
