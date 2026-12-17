# Bản đồ service WellyTalk — repo nào làm gì, gọi nhau ra sao

> Khảo sát 2026-12-16 từ `/Users/hango/StackTechProjects` (chỉ đọc), trên nhánh đang checkout ở máy. Không chạy service nào.
> **[code]** = thấy trực tiếp trong code/README. **[suy]** = suy luận, chưa kiểm được.

## 1. Đọc nhanh cho người làm FE

- Backend mới viết bằng Go (go-zero), gồm nhiều service. Giữa các service nói chuyện bằng **gRPC** (gọi hàm qua mạng). FE gọi HTTP qua gateway APISIX, gateway chuyển thành gRPC; route được sinh từ `proto-repo` (`scripts/generate_apisix_routes.py`) [code].
- **Redis** giữ trạng thái chat đang diễn ra; **Kafka** là hàng đợi để ghi DB và chia việc sau đó; **Centrifugo** đẩy sự kiện realtime về FE.
- Có **hai hệ thống**. Chọn sai hệ là đọc sai hoàn toàn:

| Hệ | FE | BE |
| --- | --- | --- |
| WellyTalk mới | `wellytalk-monorepo` (`apps/workbench`, `widget`, `sdk`, `passport`), `wellytalk-website` | `BE_Repo/*` |
| CS cũ (legacy) | `cs-frontend` (Flutter), `cra-chat-bubble-plugin-frontend`, `chat-sdk-iframe-frontend` | **Không có trên máy** (trỏ `*.stacktech.org`). `data-migrate` chuyển dữ liệu cũ sang mới [code] |

## 2. Sơ đồ hai bản

Bản tương tác (bấm vào ô để xem liên kết): [service-map.html](service-map.html). Nguồn dữ liệu: [repo-map.json](../repo-map.json); sửa file đó rồi chạy `node scripts/repo-map-page.mjs`.

### Bản cũ

```mermaid
flowchart LR
  cs_frontend["cs-frontend"]
  chat_sdk_iframe["chat-sdk-iframe"]
  cra_chat_bubble["cra-chat-bubble"]
  old_backend["old-backend"]
  chat_sdk_iframe -.->|iframe| cra_chat_bubble
  cs_frontend -->|http| old_backend
  cra_chat_bubble -->|http| old_backend
```

`chat-sdk-iframe` nhúng script vào website khách và mở `cra-chat-bubble` trong iframe [suy: theo `CHAT_URL` và `wellytalk-monorepo/AGENTS.md`]. README của hai repo này đặt tên ngược nhau, đừng tin tên.

### Bản mới

```mermaid
flowchart LR
  wellytalk_monorepo["wellytalk-monorepo"]
  cs_agent_rpc["cs-agent-rpc"]
  cs_visitor_rpc["cs-visitor-rpc"]
  passport["passport"]
  cs_helpcenter_rpc["cs-helpcenter-rpc"]
  cs_chat_rpc["cs-chat-rpc"]
  cs_storage_rpc["cs-storage-rpc"]
  cs_consumer_worker["cs-consumer-worker"]
  cs_job_rpc["cs-job-rpc"]
  cs_import_export_rpc["cs-import-export-rpc"]
  billing_rpc["billing-rpc"]
  sequence_rpc["sequence-rpc"]
  proto_repo["proto-repo"]
  go_common_tools["go-common-tools"]
  ai_agent["ai-agent"]
  wellytalk_monorepo -->|http| cs_agent_rpc
  wellytalk_monorepo -->|http| cs_visitor_rpc
  wellytalk_monorepo -->|http| passport
  wellytalk_monorepo -->|http| cs_helpcenter_rpc
  cs_agent_rpc -->|grpc| cs_chat_rpc
  cs_agent_rpc -->|grpc| cs_storage_rpc
  cs_agent_rpc -->|grpc| passport
  cs_visitor_rpc -->|grpc| cs_chat_rpc
  cs_visitor_rpc -->|grpc| cs_storage_rpc
  cs_visitor_rpc -->|grpc| cs_agent_rpc
  cs_helpcenter_rpc -->|grpc| passport
  cs_chat_rpc -->|grpc| cs_agent_rpc
  cs_chat_rpc -->|grpc| cs_storage_rpc
  cs_chat_rpc -->|kafka| cs_consumer_worker
  cs_consumer_worker -->|grpc| cs_chat_rpc
  cs_job_rpc -->|kafka| cs_consumer_worker
  cs_job_rpc -->|grpc| cs_chat_rpc
  cs_job_rpc -->|grpc| cs_storage_rpc
  cs_job_rpc -->|grpc| cs_agent_rpc
  cs_job_rpc -->|grpc| passport
  cs_chat_rpc -->|realtime| wellytalk_monorepo
  cs_chat_rpc -->|grpc| ai_agent
  ai_agent -->|grpc| cs_chat_rpc
  cs_agent_rpc -.->|db| cs_import_export_rpc
```

### Cũ → mới [code: `wellytalk-monorepo/AGENTS.md`; dòng workbench là đối chiếu theo chức năng]

| Bản cũ | Bản mới | Là gì |
| --- | --- | --- |
| `cs-frontend` | `apps/workbench` | Màn hình nhân viên CS |
| `cra-chat-bubble` | `apps/widget` | Chat của khách (trong iframe) |
| `chat-sdk-iframe` | `apps/sdk` | Script nhúng vào website khách |
| `(đăng nhập cũ)` | `apps/passport` | Đăng nhập / SSO |

## 3. Từng repo (`BE_Repo/`)

| Repo | Làm gì | Gọi tới |
| --- | --- | --- |
| `cs-agent-rpc` | API cho workbench: agent, group, website, label, quick answer, routing, SLA, report, dashboard, knowledge, form, dịch, billing… | chat, storage, passport |
| `cs-visitor-rpc` | API cho khách (widget/SDK): token, config widget, tin nhắn, dịch | chat, storage, agent |
| `cs-chat-rpc` | Lõi chat: tạo/đóng/gán/chuyển hội thoại, hàng đợi, routing, automation, đẩy realtime | agent, storage, AI agent |
| `cs-storage-rpc` | Ghi/đọc DB hội thoại và tin nhắn, lưu trữ, số liệu report | — |
| `cs-consumer-worker` | Đọc Kafka rồi gọi lại chat: ghi DB, xả hàng đợi, chạy automation | chat |
| `cs-job-rpc` | Cron và xử lý bù: đồng bộ tồn, vòng đời hội thoại, visitor offline, auto kick agent, dashboard | chat, storage, agent, passport |
| `passport` | Đăng nhập, OAuth, CID (công ty), user, role, quyền | — |
| `cs-helpcenter-rpc` | CMS và trang help center công khai | passport |
| `cs-import-export-rpc` | Worker xuất dataset ra ZIP lên S3 | DB, Redis, S3 |
| `billing-rpc` | Nạp tiền (USOTC) | Chưa thấy service local nào gọi |
| `sequence-rpc` | Sinh số thứ tự | Chưa thấy service local nào gọi |
| `appconfigs` | Cấu hình môi trường (APISIX static domain, Centrifugo origins) | — |
| `data-migrate` | Chuyển một công ty từ CS cũ sang mới | DB cũ (chỉ đọc), DB mới |

Kafka [code]: `chat_conversations`, `chat_messages` (ghi DB qua `ForceSyncToDB`); `chat_agent_routing` (`TriggerDrainQueue`); `cs.automation.task.v1` (`RunAutomationTask`).

## 4. Cách tự chọn repo (bot dùng, không cần hỏi)

| Dấu hiệu trong báo lỗi | Đi đâu |
| --- | --- |
| URL/API `/cs/v1/visitor/*`, lỗi ở widget của khách | `cs-visitor-rpc` → theo lời gọi sang chat/storage/agent |
| `/cs/v1/*` khác, màn hình workbench | `cs-agent-rpc` |
| `/passport/v1/*`, đăng nhập, đổi CID, quyền | `passport` |
| `/helpcenter/v1/*` | `cs-helpcenter-rpc` |
| Gán/chuyển/đóng chat, hàng đợi, automation, welcome/handoff | `cs-chat-rpc` |
| Tin nhắn mất/trùng, lịch sử sai, số report sai | `cs-storage-rpc`, rồi `cs-consumer-worker` |
| Việc xảy ra "sau một lúc" (tự đóng, tự kick, nhắc, offline) | `cs-job-rpc`, rồi logic ở `cs-chat-rpc` |
| Không nhận realtime | `cs-chat-rpc` (publish), `wellytalk-monorepo/packages/realtime` (nhận) |
| Export dataset | `cs-agent-rpc` (tạo task), `cs-import-export-rpc` (chạy) |
| `*.stacktech.org`, giao diện Flutter cũ, chat bubble cũ | FE legacy; phần BE ghi rõ "không có source" |

**Lần từ URL ra code** (cách chắc nhất, [code]): trong `BE_Repo/proto-repo`, `git grep '"/cs/v1/..."'` → file `<service>/desc/**.proto` có `google.api.http` → tên service và tên RPC. Phía FE, thư mục trong `packages/api-client/src/generated/backend/endpoints/` cũng theo mẫu `<service>-<nhóm>`.

1. Từ proto lấy service, tên RPC, field request/response. `proto-repo` đổi theo phiên bản: đọc đúng phiên bản ghi trong `go.mod` của service.
2. Trong service đó, tìm `internal/logic/<domain>/<module>/<tên_hàm>_logic.go`.
3. Trong logic thấy gọi client của service khác thì nhảy sang service đó, cùng quy tắc.
4. Mã lỗi: `pkg/bizcode/*.go` của service; cách đóng gói lỗi ở `go-common-tools/errcode` (mỗi lỗi mang `domain` là service sinh ra nó).

## 5. Nhánh và bản deploy

Các repo BE có `develop`, `uat`, `release`, `main`; tag `release-vX.Y.Z` và `uat-MMDDHHMM` [code, đã xem ở chat/agent/passport]. Suy đoán: production chạy tag `release-v*` mới nhất [suy, cần xác nhận bằng GitLab deployments]. Repo ở máy có thể cũ hơn remote.

## 6. Chỗ còn mù

| Thiếu | Ảnh hưởng | Cách bổ sung |
| --- | --- | --- |
| `billing-rpc` trong `proto-repo` | Chỉ có ở nhánh `develop`, không ở `main` | đọc theo nhánh/phiên bản |
| BE legacy | Lỗi ở hệ cũ chỉ truy được tới FE | clone nếu còn bảo trì |
| AI agent service | Lỗi trả lời AI dừng ở ranh giới | clone nếu cần |
| Cấu hình APISIX đang chạy thật | Route suy từ proto, chưa đối chiếu với môi trường | hỏi DevOps khi cần |
