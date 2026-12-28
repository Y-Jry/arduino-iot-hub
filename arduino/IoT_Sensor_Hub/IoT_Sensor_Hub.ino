/*
 * ============================================================
 *  IoT_Sensor_Hub  —  Arduino Nano 物聯網感測中樞
 * ============================================================
 *  開發環境 : Arduino IDE 1.8.19
 *  開發板   : Arduino Nano (ATmega328P, Old Bootloader) + Nano Sensor Shield
 *  序列速率 : 115200 bps
 *
 *  【腳位配置】
 *    光敏模組 AO  -> A0        光敏模組 DO -> D3
 *    DHT11 DATA   -> D2
 *    DS18B20 DATA -> D4        (兩支探頭並聯於同一條 1-Wire 匯流排)
 *    RGB LED (共陰) R -> D9, G -> D10, B -> D11   (各串 220Ω)
 *    1602 I2C LCD -> SDA = A4, SCL = A5, 位址 0x3F
 *
 *  【序列埠通訊協定】(以 \n 結尾的文字行)
 *    Arduino -> 網頁 :
 *      D,<ms>,<AO>,<DO>,<DHT溫度>,<DHT濕度>,<DS1>,<DS2>,<R>,<G>,<B>   感測資料 (每秒 1 筆, 無效值為 NA)
 *      S,<R>,<G>,<B>                                                  LED 目前狀態
 *      [INFO] / [WARN] / [CMD] / [BOOT] ...                           程式運作訊息
 *    網頁 -> Arduino :
 *      R1 / R0 / G1 / G0 / B1 / B0   控制紅/綠/藍 LED 開(1)/關(0)
 *      ALL0                          三顆 LED 全關
 *      ?                             查詢 LED 狀態
 * ============================================================
 */

#include <Wire.h>               // 引入 I2C 通訊函式庫 (Arduino 內建)
#include <LiquidCrystal_I2C.h>  // 引入 1602 I2C LCD 函式庫 (需另外安裝)
#include <DHT.h>                // 引入 DHT 溫濕度感測器函式庫 (需另外安裝)
#include <OneWire.h>            // 引入 1-Wire 匯流排函式庫 (需另外安裝)
#include <DallasTemperature.h>  // 引入 DS18B20 溫度感測器函式庫 (需另外安裝)

// ---------------------------- 腳位定義 ----------------------------
#define PIN_LDR_AO  A0          // 光敏模組類比輸出 AO 接 A0
#define PIN_LDR_DO  3           // 光敏模組數位輸出 DO 接 D3
#define PIN_DHT     2           // DHT11 資料腳接 D2
#define PIN_DS18B20 4           // DS18B20 資料匯流排接 D4
#define PIN_LED_R   9           // 紅色 LED 接 D9 (PWM 腳位)
#define PIN_LED_G   10          // 綠色 LED 接 D10 (PWM 腳位)
#define PIN_LED_B   11          // 藍色 LED 接 D11 (PWM 腳位)

// ---------------------------- 參數設定 ----------------------------
#define LCD_ADDR        0x3F    // 1602 I2C LCD 的 I2C 位址 (依需求為 0x3F)
#define LCD_COLS        16      // LCD 每行 16 個字元
#define LCD_ROWS        2       // LCD 共 2 行
#define SERIAL_BAUD     115200  // 序列埠速率 115200
#define SEND_INTERVAL   1000UL  // 每 1000ms 傳送一筆感測資料到序列埠
#define DHT_INTERVAL    2000UL  // 每 2000ms 讀取一次 DHT11 (DHT11 至少間隔 1 秒)
#define DS_INTERVAL     2000UL  // 每 2000ms 啟動一次 DS18B20 轉換
#define DS_CONVERT_MS   800UL   // DS18B20 12 位元轉換約 750ms, 這裡等待 800ms
#define LCD_PAGE_MS     3000UL  // LCD 每 3000ms 切換到下一頁
#define LCD_REFRESH_MS  500UL   // LCD 每 500ms 重繪一次目前頁面數值
#define LCD_PAGES       6       // LCD 輪播總頁數 (6 組感測資料)
#define CMD_BUF_SIZE    16      // 指令緩衝區大小 (含結尾字元)

// ---------------------------- 物件宣告 ----------------------------
LiquidCrystal_I2C lcd(LCD_ADDR, LCD_COLS, LCD_ROWS); // 建立 LCD 物件
DHT dht(PIN_DHT, DHT11);                             // 建立 DHT11 物件
OneWire oneWire(PIN_DS18B20);                        // 建立 1-Wire 匯流排物件
DallasTemperature ds18b20(&oneWire);                 // 建立 DS18B20 物件並綁定匯流排

// ---------------------------- 全域變數 ----------------------------
int   ldrAO = 0;                    // 光敏模組 AO 讀值 (0~1023)
int   ldrDO = 0;                    // 光敏模組 DO 讀值 (0 或 1)
float dhtTemp = NAN;                // DHT11 溫度 (°C), NAN 代表尚無有效值
float dhtHumi = NAN;                // DHT11 濕度 (%RH), NAN 代表尚無有效值
float ds1Temp = NAN;                // 第 1 支 DS18B20 溫度 (°C)
float ds2Temp = NAN;                // 第 2 支 DS18B20 溫度 (°C)
bool  ledR = false;                 // 紅色 LED 目前狀態 (true = 亮)
bool  ledG = false;                 // 綠色 LED 目前狀態
bool  ledB = false;                 // 藍色 LED 目前狀態
bool  lcdOK = false;                // LCD 是否偵測到 (找不到時略過 LCD 操作)
uint8_t dsCount = 0;                // 匯流排上偵測到的 DS18B20 數量
bool  dsWaiting = false;            // 是否正在等待 DS18B20 轉換完成
uint8_t lcdPage = 0;                // LCD 目前顯示的頁碼 (0~5)
unsigned long tSend = 0;            // 上次傳送資料的時間戳記
unsigned long tDht = 0;             // 上次讀取 DHT11 的時間戳記
unsigned long tDsReq = 0;           // 上次啟動 DS18B20 轉換的時間戳記
unsigned long tLcdPage = 0;         // 上次切換 LCD 頁面的時間戳記
unsigned long tLcdDraw = 0;         // 上次重繪 LCD 的時間戳記
char cmdBuf[CMD_BUF_SIZE];          // 序列埠指令接收緩衝區
uint8_t cmdLen = 0;                 // 緩衝區目前已接收的字元數

// ---------------------------- 輔助函式 ----------------------------

// 列印浮點數；若為 NAN 則印出 NA (供網頁端辨識為無效值)
void printVal(float v, uint8_t digits) {            // 參數: 數值、小數位數
  if (isnan(v)) {                                   // 若數值無效
    Serial.print(F("NA"));                          // 印出 NA
  } else {                                          // 否則
    Serial.print(v, digits);                        // 印出數值
  }                                                 // 結束判斷
}                                                   // 結束函式

// 將 LED 邏輯狀態輸出到實體腳位 (共陰 LED: HIGH = 亮)
void applyLeds() {                                  // 套用 LED 狀態
  digitalWrite(PIN_LED_R, ledR ? HIGH : LOW);       // 輸出紅色 LED
  digitalWrite(PIN_LED_G, ledG ? HIGH : LOW);       // 輸出綠色 LED
  digitalWrite(PIN_LED_B, ledB ? HIGH : LOW);       // 輸出藍色 LED
}                                                   // 結束函式

// 傳送 LED 狀態行 S,R,G,B 給網頁
void sendLedStatus() {                              // 回報 LED 狀態
  Serial.print(F("S,"));                            // 狀態行開頭
  Serial.print(ledR ? 1 : 0);                       // 紅色狀態
  Serial.print(',');                                // 逗號分隔
  Serial.print(ledG ? 1 : 0);                       // 綠色狀態
  Serial.print(',');                                // 逗號分隔
  Serial.println(ledB ? 1 : 0);                     // 藍色狀態並換行
}                                                   // 結束函式

// 將文字靠左輸出到 LCD 指定行，並以空白補滿 16 字元 (避免 clear() 造成閃爍)
void lcdRow(uint8_t row, const char *text) {        // 參數: 行號、文字
  if (!lcdOK) return;                               // LCD 不存在則直接離開
  char line[LCD_COLS + 1];                          // 建立 16 字元 + 結尾字元的暫存區
  uint8_t i = 0;                                    // 字元索引
  while (i < LCD_COLS && text[i] != '\0') {         // 複製文字直到結尾或滿 16 字
    line[i] = text[i];                              // 複製單一字元
    i++;                                            // 索引加一
  }                                                 // 結束複製迴圈
  while (i < LCD_COLS) {                            // 不足 16 字的部分
    line[i] = ' ';                                  // 以空白補滿
    i++;                                            // 索引加一
  }                                                 // 結束補空白迴圈
  line[LCD_COLS] = '\0';                            // 加上字串結尾
  lcd.setCursor(0, row);                            // 移動游標到該行開頭
  lcd.print(line);                                  // 輸出整行文字
}                                                   // 結束函式

// 依目前頁碼繪製 LCD 內容 (共 6 頁輪播)
void drawLcd() {                                    // 繪製 LCD 目前頁面
  char row0[LCD_COLS + 1];                          // 第一行文字暫存區
  char row1[LCD_COLS + 1];                          // 第二行文字暫存區
  char num[10];                                     // 數字轉文字暫存區
  switch (lcdPage) {                                // 依頁碼決定顯示內容
    case 0:                                         // 第 1 頁: 光敏 AO
      snprintf(row0, sizeof(row0), "1/6 LDR AO");   // 標題
      snprintf(row1, sizeof(row1), "Value: %d", ldrAO); // 類比數值
      break;                                        // 結束此頁
    case 1:                                         // 第 2 頁: 光敏 DO
      snprintf(row0, sizeof(row0), "2/6 LDR DO");   // 標題
      snprintf(row1, sizeof(row1), "Level: %s", ldrDO ? "HIGH" : "LOW"); // 數位準位
      break;                                        // 結束此頁
    case 2:                                         // 第 3 頁: DHT11 溫度
      snprintf(row0, sizeof(row0), "3/6 DHT11 Temp"); // 標題
      if (isnan(dhtTemp)) {                         // 若無有效值
        snprintf(row1, sizeof(row1), "N/A");        // 顯示 N/A
      } else {                                      // 否則
        dtostrf(dhtTemp, 0, 1, num);                // 浮點數轉字串 (AVR 的 snprintf 不支援 %f)
        snprintf(row1, sizeof(row1), "%s%cC", num, (char)223); // 加上度符號與 C (223 為 LCD 內建度符號)
      }                                             // 結束判斷
      break;                                        // 結束此頁
    case 3:                                         // 第 4 頁: DHT11 濕度
      snprintf(row0, sizeof(row0), "4/6 DHT11 Humi"); // 標題
      if (isnan(dhtHumi)) {                         // 若無有效值
        snprintf(row1, sizeof(row1), "N/A");        // 顯示 N/A
      } else {                                      // 否則
        dtostrf(dhtHumi, 0, 1, num);                // 浮點數轉字串
        snprintf(row1, sizeof(row1), "%s %%RH", num); // 加上單位 (%% 輸出一個 % 字元)
      }                                             // 結束判斷
      break;                                        // 結束此頁
    case 4:                                         // 第 5 頁: DS18B20 #1
      snprintf(row0, sizeof(row0), "5/6 DS18B20 #1"); // 標題
      if (isnan(ds1Temp)) {                         // 若無有效值
        snprintf(row1, sizeof(row1), "N/A");        // 顯示 N/A
      } else {                                      // 否則
        dtostrf(ds1Temp, 0, 2, num);                // 浮點數轉字串 (2 位小數)
        snprintf(row1, sizeof(row1), "%s%cC", num, (char)223); // 加上度符號與 C
      }                                             // 結束判斷
      break;                                        // 結束此頁
    default:                                        // 第 6 頁: DS18B20 #2
      snprintf(row0, sizeof(row0), "6/6 DS18B20 #2"); // 標題
      if (isnan(ds2Temp)) {                         // 若無有效值
        snprintf(row1, sizeof(row1), "N/A");        // 顯示 N/A
      } else {                                      // 否則
        dtostrf(ds2Temp, 0, 2, num);                // 浮點數轉字串 (2 位小數)
        snprintf(row1, sizeof(row1), "%s%cC", num, (char)223); // 加上度符號與 C
      }                                             // 結束判斷
      break;                                        // 結束此頁
  }                                                 // 結束 switch
  lcdRow(0, row0);                                  // 輸出第一行
  lcdRow(1, row1);                                  // 輸出第二行
}                                                   // 結束函式

// 讀取光敏模組 AO / DO
void readLdr() {                                    // 讀取光敏模組
  ldrAO = analogRead(PIN_LDR_AO);                   // 讀取類比值 0~1023
  ldrDO = digitalRead(PIN_LDR_DO) ? 1 : 0;          // 讀取數位值 0 或 1
}                                                   // 結束函式

// 讀取 DHT11 (自行以 millis 控制間隔, 不阻塞)
void readDht() {                                    // 讀取 DHT11
  float h = dht.readHumidity();                     // 讀取濕度
  float t = dht.readTemperature();                  // 讀取溫度 (攝氏)
  if (isnan(h) || isnan(t)) {                       // 若任一讀值失敗
    Serial.println(F("[WARN] DHT11 讀取失敗, 沿用上一筆有效值")); // 輸出警告 (保留舊值避免圖表出現空洞)
    return;                                         // 離開函式
  }                                                 // 結束判斷
  dhtHumi = h;                                      // 更新濕度
  dhtTemp = t;                                      // 更新溫度
}                                                   // 結束函式

// DS18B20 非阻塞流程: 先下達轉換指令, 等待約 800ms 後再取值
void updateDs18b20(unsigned long now) {             // 參數: 目前時間
  if (dsCount == 0) return;                         // 沒偵測到任何感測器就不處理
  if (!dsWaiting && (now - tDsReq >= DS_INTERVAL)) { // 若未在等待且已到更新時間
    ds18b20.requestTemperatures();                  // 下達轉換指令 (已設定為不等待, 立即返回)
    tDsReq = now;                                   // 記錄啟動時間
    dsWaiting = true;                               // 進入等待轉換狀態
  } else if (dsWaiting && (now - tDsReq >= DS_CONVERT_MS)) { // 若等待時間已足夠
    float t1 = ds18b20.getTempCByIndex(0);          // 讀取第 1 支溫度
    ds1Temp = (t1 > -100.0) ? t1 : NAN;             // -127 代表斷線, 轉為 NAN
    if (dsCount >= 2) {                             // 若有第 2 支
      float t2 = ds18b20.getTempCByIndex(1);        // 讀取第 2 支溫度
      ds2Temp = (t2 > -100.0) ? t2 : NAN;           // -127 代表斷線, 轉為 NAN
    }                                               // 結束第 2 支判斷
    dsWaiting = false;                              // 結束等待狀態
  }                                                 // 結束判斷
}                                                   // 結束函式

// 傳送一筆感測資料行 D,...
void sendData(unsigned long now) {                  // 參數: 目前時間
  Serial.print(F("D,"));                            // 資料行開頭
  Serial.print(now);                                // 開機後毫秒數
  Serial.print(',');                                // 逗號分隔
  Serial.print(ldrAO);                              // 光敏 AO
  Serial.print(',');                                // 逗號分隔
  Serial.print(ldrDO);                              // 光敏 DO
  Serial.print(',');                                // 逗號分隔
  printVal(dhtTemp, 1);                             // DHT11 溫度
  Serial.print(',');                                // 逗號分隔
  printVal(dhtHumi, 1);                             // DHT11 濕度
  Serial.print(',');                                // 逗號分隔
  printVal(ds1Temp, 2);                             // DS18B20 #1 溫度
  Serial.print(',');                                // 逗號分隔
  printVal(ds2Temp, 2);                             // DS18B20 #2 溫度
  Serial.print(',');                                // 逗號分隔
  Serial.print(ledR ? 1 : 0);                       // 紅色 LED 狀態
  Serial.print(',');                                // 逗號分隔
  Serial.print(ledG ? 1 : 0);                       // 綠色 LED 狀態
  Serial.print(',');                                // 逗號分隔
  Serial.println(ledB ? 1 : 0);                     // 藍色 LED 狀態並換行
}                                                   // 結束函式

// 設定單一顏色 LED 並回報
void setLed(char color, bool on) {                  // 參數: 顏色字元、開關
  if (color == 'R') ledR = on;                      // 設定紅色
  else if (color == 'G') ledG = on;                 // 設定綠色
  else if (color == 'B') ledB = on;                 // 設定藍色
  applyLeds();                                      // 輸出到實體腳位
  Serial.print(F("[CMD] LED "));                    // 運作訊息: 指令
  Serial.print(color);                              // 顏色
  Serial.println(on ? F(" -> ON") : F(" -> OFF"));  // 開或關
  sendLedStatus();                                  // 立即回報最新狀態給網頁
}                                                   // 結束函式

// 解析並執行一行指令
void handleCommand(const char *cmd) {               // 參數: 指令字串
  if (strcmp(cmd, "R1") == 0) setLed('R', true);        // 紅燈開
  else if (strcmp(cmd, "R0") == 0) setLed('R', false);  // 紅燈關
  else if (strcmp(cmd, "G1") == 0) setLed('G', true);   // 綠燈開
  else if (strcmp(cmd, "G0") == 0) setLed('G', false);  // 綠燈關
  else if (strcmp(cmd, "B1") == 0) setLed('B', true);   // 藍燈開
  else if (strcmp(cmd, "B0") == 0) setLed('B', false);  // 藍燈關
  else if (strcmp(cmd, "ALL0") == 0) {              // 全部關閉
    ledR = ledG = ledB = false;                     // 三個狀態都設為關
    applyLeds();                                    // 輸出到實體腳位
    Serial.println(F("[CMD] LED ALL -> OFF"));      // 運作訊息
    sendLedStatus();                                // 回報狀態
  } else if (strcmp(cmd, "?") == 0) {               // 查詢狀態
    Serial.println(F("[CMD] 狀態查詢"));            // 運作訊息
    sendLedStatus();                                // 回報狀態
  } else {                                          // 其他未知指令
    Serial.print(F("[WARN] 未知指令: "));           // 警告訊息
    Serial.println(cmd);                            // 印出收到的內容
  }                                                 // 結束判斷
}                                                   // 結束函式

// 非阻塞讀取序列埠, 收滿一行就執行
void readSerialCommands() {                         // 處理序列埠輸入
  while (Serial.available() > 0) {                  // 只要緩衝區還有資料
    char c = (char)Serial.read();                   // 讀取一個字元
    if (c == '\r') continue;                        // 忽略 CR 字元
    if (c == '\n') {                                // 遇到換行表示指令結束
      cmdBuf[cmdLen] = '\0';                        // 補上字串結尾
      if (cmdLen > 0) handleCommand(cmdBuf);        // 非空指令才處理
      cmdLen = 0;                                   // 清空緩衝區
    } else if (cmdLen < CMD_BUF_SIZE - 1) {         // 尚未超過緩衝區大小
      cmdBuf[cmdLen++] = toupper(c);                // 轉大寫後存入 (指令不分大小寫)
    } else {                                        // 指令過長
      cmdLen = 0;                                   // 丟棄並重新開始
      Serial.println(F("[WARN] 指令過長, 已丟棄")); // 警告訊息
    }                                               // 結束判斷
  }                                                 // 結束 while
}                                                   // 結束函式

// ---------------------------- setup ----------------------------
void setup() {                                      // 開機只執行一次
  Serial.begin(SERIAL_BAUD);                        // 啟動序列埠 115200
  Serial.println();                                 // 先送空行, 讓開機訊息與雜訊分開
  Serial.println(F("[BOOT] IoT_Sensor_Hub 啟動中...")); // 開機訊息
  Serial.println(F("[BOOT] 序列速率 115200, Arduino Nano")); // 顯示平台資訊

  pinMode(PIN_LED_R, OUTPUT);                       // 紅色 LED 腳位設為輸出
  pinMode(PIN_LED_G, OUTPUT);                       // 綠色 LED 腳位設為輸出
  pinMode(PIN_LED_B, OUTPUT);                       // 藍色 LED 腳位設為輸出
  applyLeds();                                      // 開機時三顆 LED 皆為關閉
  Serial.println(F("[INFO] RGB LED 初始化完成: R=D9 G=D10 B=D11")); // 運作訊息

  pinMode(PIN_LDR_DO, INPUT);                       // 光敏 DO 腳位設為輸入
  Serial.println(F("[INFO] 光敏模組初始化完成: AO=A0 DO=D3")); // 運作訊息

  dht.begin();                                      // 啟動 DHT11
  Serial.println(F("[INFO] DHT11 初始化完成: DATA=D2")); // 運作訊息

  ds18b20.begin();                                  // 啟動 DS18B20 匯流排並搜尋裝置
  ds18b20.setWaitForConversion(false);              // 設為非阻塞模式 (不等待轉換完成)
  dsCount = ds18b20.getDeviceCount();               // 取得偵測到的感測器數量
  Serial.print(F("[INFO] DS18B20 偵測到數量: "));   // 運作訊息
  Serial.println(dsCount);                          // 印出數量
  if (dsCount < 2) {                                // 若少於 2 支
    Serial.println(F("[WARN] 預期 2 支 DS18B20, 請檢查並聯接線與 4.7k 上拉電阻")); // 警告訊息
  }                                                 // 結束判斷
  for (uint8_t i = 0; i < dsCount; i++) {           // 逐一列出每支感測器位址
    DeviceAddress addr;                             // 8 位元組位址變數
    if (ds18b20.getAddress(addr, i)) {              // 取得第 i 支的位址
      Serial.print(F("[INFO] DS18B20 #"));          // 運作訊息
      Serial.print(i + 1);                          // 編號 (從 1 開始)
      Serial.print(F(" 位址: "));                   // 運作訊息
      for (uint8_t j = 0; j < 8; j++) {             // 輸出 8 個位元組
        if (addr[j] < 16) Serial.print('0');        // 小於 0x10 補 0
        Serial.print(addr[j], HEX);                 // 以十六進位輸出
      }                                             // 結束位元組迴圈
      Serial.println();                             // 換行
    }                                               // 結束位址判斷
  }                                                 // 結束感測器迴圈

  Wire.begin();                                     // 啟動 I2C
  Wire.beginTransmission(LCD_ADDR);                 // 對 LCD 位址發送測試
  lcdOK = (Wire.endTransmission() == 0);            // 回傳 0 表示有裝置回應
  if (lcdOK) {                                      // 若找到 LCD
    lcd.init();                                     // 初始化 LCD
    lcd.backlight();                                // 開啟背光
    lcdRow(0, "IoT Sensor Hub");                    // 開機畫面第一行
    lcdRow(1, "Starting...");                       // 開機畫面第二行
    Serial.println(F("[INFO] LCD 初始化完成: 位址 0x3F")); // 運作訊息
  } else {                                          // 找不到 LCD
    Serial.println(F("[WARN] 找不到 LCD (0x3F), 請檢查 SDA/SCL 接線與位址, 程式將略過 LCD")); // 警告訊息
  }                                                 // 結束判斷

  readLdr();                                        // 先讀一次光敏模組
  readDht();                                        // 先讀一次 DHT11
  unsigned long now = millis();                     // 取得目前時間
  tSend = tDht = tDsReq = tLcdPage = tLcdDraw = now; // 所有計時器以目前時間起算
  delay(1500);                                      // 讓開機畫面停留一下 (僅 setup 內使用, 不影響 loop)
  Serial.println(F("[BOOT] 初始化完成, 開始輸出資料")); // 開機完成訊息
  sendLedStatus();                                  // 回報初始 LED 狀態給網頁
}                                                   // 結束 setup

// ---------------------------- loop ----------------------------
void loop() {                                       // 主迴圈, 全程不使用 delay
  unsigned long now = millis();                     // 取得目前時間

  readSerialCommands();                             // 隨時處理網頁傳來的指令

  if (now - tDht >= DHT_INTERVAL) {                 // 到了 DHT11 讀取時間
    tDht = now;                                     // 更新時間戳記
    readDht();                                      // 讀取 DHT11
  }                                                 // 結束判斷

  updateDs18b20(now);                               // 推進 DS18B20 非阻塞流程

  if (now - tSend >= SEND_INTERVAL) {               // 到了傳送時間
    tSend = now;                                    // 更新時間戳記
    readLdr();                                      // 讀取光敏 AO / DO
    sendData(now);                                  // 傳送資料行給網頁
  }                                                 // 結束判斷

  if (now - tLcdPage >= LCD_PAGE_MS) {              // 到了換頁時間
    tLcdPage = now;                                 // 更新時間戳記
    lcdPage = (lcdPage + 1) % LCD_PAGES;            // 切到下一頁 (0~5 循環)
    tLcdDraw = 0;                                   // 強制立刻重繪新頁面
  }                                                 // 結束判斷

  if (now - tLcdDraw >= LCD_REFRESH_MS) {           // 到了 LCD 重繪時間
    tLcdDraw = now;                                 // 更新時間戳記
    drawLcd();                                      // 繪製目前頁面
  }                                                 // 結束判斷
}                                                   // 結束 loop
