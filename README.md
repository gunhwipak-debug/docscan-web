# docscan-web

브라우저 내부에서 100% 온디바이스로 동작하는 무음 문서 스캐너 웹 앱(PWA)입니다.
촬영·테두리 보정·PDF 생성·선택적 OCR이 모두 기기 브라우저 안에서만 실행되며, 어떤 이미지도 외부 서버로 전송되지 않습니다.

## 사용 방법 (아이폰 기준)
1. Safari로 웹 주소를 열고 하단 **공유(□↑) → 홈 화면에 추가**를 누릅니다(최초 1회).
2. 홈 화면 아이콘을 눌러 문서를 비추면 최대 지원 해상도로 초점이 가장 선명한 프레임을 무음 자동 촬영합니다.
3. 보정 모드(`원본`·`문서`·`컬러`·`흑백`)와 화질(`고화질` 기본 / `표준`)을 고른 뒤 **[저장] → 파일에 저장 → 원하는 iCloud Drive 폴더**를 선택합니다.

## 오픈소스 라이선스
- OpenCV.js (Apache-2.0)
- jscanify (MIT)
- Tesseract.js & tessdata (Apache-2.0)
- pdf-lib (MIT)
- DocCornerNet LEAN 문서 코너 모델 (scanic-ml 0.2.0, MIT) — `models/LICENSE.txt`
- ONNX Runtime Web 1.23.2 및 scanic-ml 최소 WASM 빌드 (MIT) — `lib/ort/LICENSE.txt`
