# 灰柴照片工作室

本機執行的照片調色工具，可開啟 JPG、PNG 等常用圖片與相機 RAW，使用分割對照檢查調整。照片庫支援預設套用及批次匯出。局部工具包括遮色片、線性漸層與可調方向的補光。

## 選圖流程

1. 開啟照片，讓 AI 找主體或自己框出範圍，確認主體。
2. 檢查引導線、前後景、留白與畫面邊緣。比較裁切建議或移動裁切框，確認一起保留的環境。
3. 以已確認的主體分析調色與局部遮色片。在分割預覽中手動啟用 AI 調色，再逐張調整遮色片。儲存工作室專案可保留流程的確認結果。

App 的「構圖 Skill 與來源」內附 Photo Composition Critic 原文及 MIT 授權。更多來源見[第三方授權與來源](outputs/青調工作台/THIRD_PARTY_NOTICES.md)。

## 本機啟動

使用 Node.js 24 與支援 WebGL 2 的瀏覽器。從儲存庫根目錄執行下列指令，再開啟 [本機工作室](http://localhost:4177/)。

```powershell
node "outputs/青調工作台/server.mjs"
```

JPG 手動調色與選圖流程可直接使用。若要連接本機照片庫，先把 `PHOTO_STUDIO_LIBRARY` 設成自己的照片目錄，再啟動伺服器。

### RAW 與本機 AI

在 Windows 可使用 Python 3.12 安裝 RAW 功能。若有多個 Python，將 `PHOTO_STUDIO_PYTHON` 設為安裝後要使用的 Python 執行檔路徑。

```powershell
python -m pip install --target work/qingtone-raw rawpy==0.28.0 Pillow
npm ci --prefix work/qingtone-ai
```

將 [SegFormer ADE20K ONNX](https://huggingface.co/Xenova/segformer-b0-finetuned-ade-512-512/blob/d3e5499fa8701ff0453ca940a8dfeae39b2f1504/onnx/model.onnx) 下載為 `work/qingtone-ai/sky.onnx`，供天空、主體和分區調色分析使用。檔案的 SHA-256 為 `3e5c18a4be395f16646438d54c42377ddc202edfa33d5eced0c9506de75c44c2`。

若要使用 AI 自動辨識場景風格，再將 [CLIP ViT-B/32 的量化 ONNX](https://huggingface.co/Xenova/clip-vit-base-patch32/blob/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/model_quantized.onnx) 下載為 `work/qingtone-ai/scene-clip.onnx`。模型載入在本機進行。
