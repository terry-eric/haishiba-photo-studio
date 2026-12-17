# 第三方調色預設來源

青調工作台的以下預設改編自 [peva3 / Emulsion Presets](https://github.com/peva3/EmulsionPresets)，上游採用 MIT 授權。來源連結固定在查閱的版本，完整著作權與授權文字收錄於 [LICENSE-EmulsionPresets.txt](LICENSE-EmulsionPresets.txt)。

| 青調工作台預設 | 上游預設 | 改編內容 |
| --- | --- | --- |
| 雪景清亮 | [Christmas Snowy Bright](https://github.com/peva3/EmulsionPresets/blob/4312c978a3331ed69f87fd47c98a9c2a3caa2d26/Presets/Seasonal/Christmas%20Snowy%20Bright.xmp) | 提亮全圖、收斂亮部，以青色和藍色的明度及飽和度平衡雪景。 |
| 日系柔霧 | [Fujifilm Pro 400H](https://github.com/peva3/EmulsionPresets/blob/4312c978a3331ed69f87fd47c98a9c2a3caa2d26/Presets/Color-Negative/Fujifilm%20Pro%20400H.xmp) | 用低對比、柔化曲線以及降低綠色與藍色飽和度呈現淡彩。 |
| 暖調底片 | [Kodak Portra 400 Expired](https://github.com/peva3/EmulsionPresets/blob/4312c978a3331ed69f87fd47c98a9c2a3caa2d26/Presets/Color-Negative/Kodak%20Portra%20400%20Expired.xmp) | 用暖色溫、抬高黑位、分色曲線與低飽和度做出褪色感。 |

實作位於 [develop.js](develop.js)，使用青調工作台的全圖控制、RGB 曲線與 HSL。發佈工作台至 GitHub 時，請一併保留本文件與附帶的 MIT 授權檔。

## 智慧選風格的本機模型

場景辨識使用 [OpenAI CLIP ViT-B/32](https://github.com/openai/CLIP) 的 [Xenova ONNX 轉檔](https://huggingface.co/Xenova/clip-vit-base-patch32/tree/6b7c523703ae26e39be4b03774966f8571c7f523)，兩者皆標註 MIT 授權。原始授權收錄於 [LICENSE-CLIP.txt](LICENSE-CLIP.txt)。

本機執行時，把 [固定版本的量化模型](https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/model_quantized.onnx) 存到工作區的 `work/qingtone-ai/scene-clip.onnx`，與既有的 Sharp、ONNX Runtime 同目錄。SHA-256 為 `0898a3facfdb27f0a041e57649b4989cfd094e4a0040d6ae75ed69917dfc7328`。

Windows 公開版的主體遮色片使用 [U²-NetP](https://github.com/xuebinqin/U-2-Net)，採 [Apache-2.0 授權](https://github.com/xuebinqin/U-2-Net/blob/master/LICENSE)。ONNX 權重由 [rembg 發佈](https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx)，SHA-256 為 `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8`。

Windows 選裝版與本機自備的 SegFormer B0 權重均限非商業研究或評估。模型由 [NVIDIA 發布](https://huggingface.co/nvidia/segformer-b0-finetuned-ade-512-512)，安裝版使用 [Xenova 的 ONNX 轉檔](https://huggingface.co/Xenova/segformer-b0-finetuned-ade-512-512/tree/d3e5499fa8701ff0453ca940a8dfeae39b2f1504)，SHA-256 為 `3e5c18a4be395f16646438d54c42377ddc202edfa33d5eced0c9506de75c44c2`。[NVIDIA 完整原授權](https://github.com/NVlabs/SegFormer/blob/65fa8cfa9b52b6ee7e8897a98705abf8570f9e32/LICENSE) 隨 Windows 公開版收錄為 `SegFormer-LICENSE.txt`。安裝版使用的其他程式庫來源及授權見安裝目錄的「第三方授權」。

## 選圖流程的構圖 Skill

工作室的構圖檢查參考 [Erich Owens 的 Photo Composition Critic](https://github.com/curiositech/some_claude_skills/blob/f3688811a5be25896a1522bb3161532728d2db30/.claude/skills/photo-composition-critic/SKILL.md)，來源為 `curiositech/some_claude_skills`，固定於 commit `f3688811a5be25896a1522bb3161532728d2db30`。原始 [SKILL.md](third_party/photo-composition-critic/SKILL.md)、參考資料及 [MIT 授權](third_party/photo-composition-critic/LICENSE) 隨工作室附帶。UI 轉譯焦點、引導線、留白及裁切邊緣檢查，裁切候選使用工作室本機計算。


## LightCraft 與 SAM 3

Windows 版包含未修改的 [LightCraft 0.23.0 CLI](https://github.com/storytold/lightcraft/tree/v0.23.0)，保留其 NOTICE、MIT、Apache-2.0 與字型授權。crates/segment 僅適用 Apache-2.0。Windows 免安裝版隨附 [Meta SAM 3](https://github.com/facebookresearch/sam3) 的[原始權重及詞表](https://huggingface.co/facebook/sam3)，由 LightCraft 在本機推論。這些檔案適用 [SAM License](https://github.com/facebookresearch/sam3/blob/main/LICENSE)，完整條款見 `licenses/SAM-LICENSE.txt`。灰柴的雙授權不會取代這些條款。
