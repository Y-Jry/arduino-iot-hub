# IoT Sensor Hub — Arduino Nano + Web Serial 網頁監控

Arduino Nano 讀取光敏模組 (AO/DO)、DHT11、2 支 DS18B20，資料顯示於 1602 I2C LCD，並經 USB 序列埠傳到網頁（Web Serial）繪圖、存成 CSV；網頁也能控制 R/G/B 三顆 LED。網頁是單頁式應用（SPA）、RWD、可安裝（PWA），可部署到 Netlify 或 GitHub Pages。

```
arduino-iot/
├─ arduino/IoT_Sensor_Hub/IoT_Sensor_Hub.ino   Arduino 程式（逐行中文註解）
└─ docs/                                       網頁端（部署時只需要這個資料夾）
   ├─ index.html  styles.css  app.js
   ├─ manifest.webmanifest  sw.js              PWA
   └─ icons/
```

---

## 1. 硬體接線

| 元件 | 元件腳位 | Nano / Shield |
|---|---|---|
| 光敏模組 | VCC / GND / AO / DO | 5V / GND / **A0** / **D3** |
| DHT11 | VCC / GND / DATA | 5V / GND / **D2** |
| DS18B20 轉接板（2 支探頭並聯） | VCC / GND / DATA | 5V / GND / **D4** |
| RGB LED（共陰） | R / G / B / GND | **D9 / D10 / D11**（各串 220Ω）/ GND |
| 1602 LCD（I2C） | VCC / GND / SDA / SCL | 5V / GND / **A4** / **A5** |

- Sensor Shield 每排腳位順序為 G（GND）、V（VCC）、S（訊號）。
- DS18B20 的 DATA 與 VCC 之間需要 4.7kΩ 上拉電阻；多數轉接板已內建，沒有的話要自行補上。
- 接線前先拔掉 USB。DS18B20 的 VCC、GND 接反會快速發燙損壞。
- LCD 的 I2C 位址在程式中設為 `0x3F`。若 LCD 沒反應，請用 I2C Scanner 範例確認實際位址，再修改程式中的 `LCD_ADDR`。

---

## 2. 安裝 Arduino IDE 1.8.19

1. 到 <https://www.arduino.cc/en/software> 找到 **Legacy IDE (1.8.X)**，下載 1.8.19（Windows 選 Windows Win 7 and newer 的安裝檔）。
2. 執行安裝檔，一路按「I Agree」→「Next」→「Install」，驅動程式詢問時選「安裝」。
3. 如果你的 Nano 是 CH340 晶片的相容板（板子上 USB 晶片標示 CH340），插上後裝置管理員看不到 COM 埠時，需另外安裝 CH340 驅動程式（搜尋「CH340 driver」下載 WCH 官方驅動）。

## 3. 安裝第三方函式庫（共 5 個）

### 方法 A：函式庫管理員（建議）

1. 開啟 Arduino IDE，選單 **工具（Tools） → 管理程式庫（Manage Libraries…）**，或按 `Ctrl+Shift+I`。
2. 在上方搜尋框輸入下表名稱，找到後點選版本，按 **安裝（Install）**。

| 搜尋關鍵字 | 要選的函式庫 | 用途 |
|---|---|---|
| `DHT sensor library` | **DHT sensor library**，作者 Adafruit | DHT11 |
| `Adafruit Unified Sensor` | **Adafruit Unified Sensor**，作者 Adafruit | DHT 函式庫的相依套件 |
| `OneWire` | **OneWire**，作者 Jim Studt、Paul Stoffregen 等 | 1-Wire 匯流排 |
| `DallasTemperature` | **DallasTemperature**，作者 Miles Burton | DS18B20 |
| `LiquidCrystal I2C` | **LiquidCrystal I2C**，作者 Marco Schwartz（管理員只找到這個也可以直接用；Frank de Brabander 的原版亦相容） | 1602 I2C LCD |

3. 安裝 DHT sensor library 時若跳出「安裝相依套件」視窗，按 **Install all**（會連 Adafruit Unified Sensor 一起裝）。
4. `LiquidCrystal I2C` 在管理員裡通常只會找到 **Marco Schwartz** 維護的版本，它與 Frank de Brabander 原版的用法相同（`lcd.init()`、`lcd.backlight()`），本程式可直接使用。請不要改裝名稱相近但用法不同的函式庫（例如 hd44780、Adafruit 系列），否則會編譯失敗。
5. 全部裝完後，選單 **草稿碼（Sketch） → 匯入程式庫（Include Library）** 的清單中應能看到這 5 個名稱。

### 方法 B：手動安裝 ZIP（無法使用管理員時）

1. 瀏覽器開啟下列 GitHub 頁面，按綠色 **Code → Download ZIP**：
   - <https://github.com/adafruit/DHT-sensor-library>
   - <https://github.com/adafruit/Adafruit_Sensor>
   - <https://github.com/PaulStoffregen/OneWire>
   - <https://github.com/milesburton/Arduino-Temperature-Control-Library>
   - <https://github.com/fdebrabander/Arduino-LiquidCrystal-I2C-library>
2. Arduino IDE 選單 **草稿碼 → 匯入程式庫 → 加入 .ZIP 程式庫…**，選剛下載的 ZIP，逐一加入。
3. 加入完成後，建議關閉 IDE 再重新開啟。

---

## 4. 燒錄程式

1. 用 Mini-USB 線連接 Nano 與電腦。
2. 雙擊 `arduino/IoT_Sensor_Hub/IoT_Sensor_Hub.ino` 開啟。資料夾名稱與 `.ino` 檔名必須相同，請勿單獨移動 `.ino` 檔。
3. 設定開發板：
   - **工具 → 開發板 → Arduino AVR Boards → Arduino Nano**
   - **工具 → 處理器（Processor） → ATmega328P (Old Bootloader)**（相容板與多數舊款 Nano 都用這個；選錯會出現 `avrdude: stk500_getsync()` 錯誤）
   - **工具 → 序列埠（Port）** → 選擇出現的 `COMx`（拔掉 Nano 再插上，多出來的那個就是）
4. 按左上角 **✓（驗證）** 先編譯，底部顯示「編譯完成」代表函式庫都已安裝。
5. 按 **→（上傳）**。底部狀態列顯示「上傳完畢」後，Nano 會自動重啟。
6. 檢查：選單 **工具 → 序列埠監控窗**，右下角速率選 **115200**，應看到 `[BOOT]`、`[INFO]` 訊息與每秒一行的 `D,...` 資料；LCD 每 3 秒輪播一頁。
7. **使用網頁前務必關閉序列埠監控窗**，同一時間只有一個程式能佔用序列埠。

---

## 5. 序列埠通訊協定

文字行，以 `\n` 結尾，115200 bps。

| 方向 | 格式 | 說明 |
|---|---|---|
| Arduino → 網頁 | `D,ms,AO,DO,DHT溫度,DHT濕度,DS1,DS2,R,G,B` | 每秒一筆；感測器無有效值時為 `NA` |
| Arduino → 網頁 | `S,R,G,B` | LED 狀態（收到指令後立即回報） |
| Arduino → 網頁 | `[BOOT]` `[INFO]` `[WARN]` `[CMD]` 開頭的行 | 程式運作訊息 |
| 網頁 → Arduino | `R1` `R0` `G1` `G0` `B1` `B0` | 開／關單一 LED |
| 網頁 → Arduino | `ALL0` / `?` | 全關／查詢狀態 |

---

## 6. 網頁使用方式

需使用**桌面版 Chrome 或 Edge（89 以上）**，並以 HTTPS 或 `localhost` 開啟。Firefox、Safari 不支援 Web Serial。

1. **分頁「連線與資料」**：選速率（預設 115200）→ 按「連線」→ 瀏覽器跳出視窗選擇 Arduino 的序列埠 → 按「連線」。Nano 會重啟，約 2 秒後開始出資料。
2. 即時數值以卡片呈現：光敏（AO 圓柱圖與近 1 分鐘最高／最低／平均、DO 準位）、DHT11 濕度圓環、DHT11 與兩支 DS18B20 的溫度與迷你走勢，並顯示與 1 分鐘前的差異。
3. 「啟用雙向控制」預設為停止（只接收資料）；按下後才能從網頁控制 LED。
4. 「下載 CSV」欄位為：日期、時間、光敏AO、光敏DO、DHT溫度、濕度、ds1溫度、ds2溫度（UTF-8 含 BOM，Excel 直接開啟不會亂碼；無有效值的欄位留空）。資料只存在網頁記憶體，重新整理前請先下載。
5. **分頁「趨勢圖」**：點選上方標籤切換感測資料（含「三組溫度比較」），右上角切換時間範圍 10～60 分鐘；Y 軸會依所選資料自動調整，並顯示現值、與 1 分鐘前的差異，以及所選範圍的最高、最低、平均與筆數。滑鼠移到圖上可看數值。
6. **分頁「LED 控制」**：按 R／G／B 按鈕切換；按鈕與腳位狀態以 Arduino 回報為準。

安裝成 App：Chrome 網址列右側的「安裝」圖示，或選單 → 「安裝 IoT Sensor Hub」。

本機測試：在 `docs` 資料夾執行 `python -m http.server 8000`，開啟 `http://localhost:8000`。

---

## 7. 部署到公共網路

兩種方式都只需要 `docs` 資料夾的內容。部署後網址是 HTTPS，Web Serial 與 PWA 才能正常運作。

### 方式 A：Netlify Drop（最快，不用寫指令）

1. 瀏覽器開啟 <https://app.netlify.com/drop>。
2. 開啟檔案總管，找到本專案的 **`docs` 資料夾**（資料夾內要直接看到 `index.html`）。
3. 把 `docs` 資料夾**整個拖曳**到網頁中間標示「Drag and drop your site output folder here」的虛線區域，放開滑鼠。
4. 等待上傳（幾秒），頁面會顯示一個隨機網址，例如 `https://xxxxxxxx.netlify.app`。點開即可使用。
5. 未登入的 Drop 網站只會保留一段有限時間（頁面會顯示倒數提示）。要長期保存：按頁面上的 **Sign up / Claim this site**，用 Email 或 GitHub 註冊並登入，網站就會歸到你的帳號下。
6. 改網址：登入後進入該網站 → **Site configuration**（或 Site settings） → **Change site name**，輸入自訂名稱，例如 `my-sensor-hub`，網址變為 `https://my-sensor-hub.netlify.app`。
7. 更新網頁：進入該網站的 **Deploys** 分頁，把新版 `docs` 資料夾再拖曳進去即可。

> Netlify 後台的按鈕名稱可能隨改版略有不同，找意思相同的項目即可。

### 方式 B：GitHub Pages

**網頁介面（不用裝 Git）**

1. 登入 <https://github.com>，右上角 **＋ → New repository**。
2. **Repository name** 填 `arduino-iot-hub`（可自訂），選 **Public**，按 **Create repository**。
3. 在新 repo 頁面按 **uploading an existing file**。
4. 把專案裡的 `docs` 資料夾（連同 `arduino` 資料夾與 `README.md` 也可以一起）拖曳進上傳區。確認清單中出現 `docs/index.html`，下方按 **Commit changes**。
5. 進入 repo 的 **Settings → Pages**（左側選單）。
6. 在 **Build and deployment** 區塊：**Source** 選 **Deploy from a branch**；**Branch** 選 `main`，旁邊的資料夾下拉選 **/docs**；按 **Save**。
7. 等 1～2 分鐘，重新整理該頁，上方會出現 **Your site is live at** `https://<你的帳號>.github.io/arduino-iot-hub/`。點開即可使用。
8. 更新網頁：直接修改或重新上傳檔案並 Commit，約 1 分鐘後自動更新。

**用 Git 指令**

```bash
cd arduino-iot
git init -b main
git add .
git commit -m "IoT Sensor Hub"
git remote add origin https://github.com/<你的帳號>/arduino-iot-hub.git
git push -u origin main
```

接著做上面第 5～7 步設定 Pages。

---

## 8. 疑難排解

| 現象 | 處理 |
|---|---|
| 上傳失敗 `stk500_getsync()` | 處理器改選 **ATmega328P (Old Bootloader)**，並確認 Port 正確 |
| 網頁選不到序列埠／無法開啟 | 關閉 Arduino IDE 序列埠監控窗與其他佔用序列埠的程式；USB 線需為可傳資料的線 |
| 網頁連線後沒資料 | 等 2 秒讓 Nano 重啟；速率需與程式一致（115200） |
| LCD 全黑或只有色塊 | 轉動 I2C 背板上藍色電位器調整對比；確認接 5V；用 I2C Scanner 確認位址 |
| `[WARN] 找不到 LCD (0x3F)` | 檢查 SDA→A4、SCL→A5，或把 `LCD_ADDR` 改成掃描到的位址 |
| `DS18B20 偵測到數量: 0` 或 `1` | 檢查 DATA/VCC/GND 並聯是否牢固，DATA 與 VCC 間要有 4.7kΩ 上拉 |
| `[WARN] DHT11 讀取失敗` | 檢查接線與供電（5V）；偶發失敗屬正常，程式會沿用上一筆有效值 |
| DS18B20 #1 與 #2 順序對調 | 順序依匯流排位址排序，開機訊息會列出兩支的位址，可用手握其中一支探頭看哪個溫度上升來辨識 |
| 光敏 AO 數值方向相反 | 依模組而異，亮暗與數值大小的關係以實測為準 |
