# docscan-web

브라우저 내부에서 100% 온디바이스로 동작하는 무음 문서 스캐너 웹 앱(PWA)입니다.
촬영·테두리 보정·PDF 생성·선택적 OCR이 모두 기기 브라우저 안에서만 실행되며, 어떤 이미지도 외부 서버로 전송되지 않습니다.

## 사용 방법 (아이폰 기준)
1. Safari로 웹 주소를 열고 하단 **공유(□↑) → 홈 화면에 추가**를 누릅니다(최초 1회).
2. 홈 화면 아이콘을 눌러 문서를 비추면 최대 지원 해상도로 초점이 가장 선명한 프레임을 무음 자동 촬영합니다.
3. 보정 모드(`원본`·`문서`·`컬러`·`흑백`)와 화질(`고화질` 기본 / `표준`)을 고른 뒤 **[저장] → 파일에 저장 → 원하는 iCloud Drive 폴더**를 선택합니다.

v7을 받으려면 홈 화면 앱을 완전히 닫았다가 다시 엽니다. 한 장을 찍으면 `새 페이지를 기다리는 중`이 표시됩니다. 이 상태에서도 촬영 버튼을 누를 수 있습니다. 상단 상태 배지(`준비됨 · v7 ML`)를 빠르게 3번 탭하면 실시간 진단 표시를 켜거나 끌 수 있습니다.

## 오픈소스 라이선스
- OpenCV.js (Apache-2.0)
- jscanify (MIT)
- Tesseract.js & tessdata (Apache-2.0)
- pdf-lib (MIT)
- DocCornerNet LEAN 문서 코너 모델 (scanic-ml 0.2.0, MIT) — `models/LICENSE.txt`
- ONNX Runtime Web 1.23.2 및 scanic-ml 최소 WASM 빌드 (MIT) — `lib/ort/LICENSE.txt`

모델 학습에 쓰인 DocCornerDataset에는 MIDV-500, MIDV-2019, SmartDoc의 연구용 표시 자료가 포함됩니다. 이 앱은 학습 데이터 이미지를 배포하지 않으며, 현재 개인·비상업 용도로 공개하는 형태는 유지할 수 있습니다. 상업용 서비스나 기관 공식 배포로 전환하기 전에는 상업 이용이 허용된 데이터로 학습한 모델로 교체하거나 법무 검토를 거쳐야 합니다.

[DocCornerDataset 데이터 카드](https://huggingface.co/datasets/mapo80/DocCornerDataset)
