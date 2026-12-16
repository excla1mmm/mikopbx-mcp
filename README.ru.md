# mikopbx-mcp

MCP-сервер для [MikoPBX](https://github.com/mikopbx/Core), открытой АТС на базе Asterisk.
С ним Claude, Cursor, ChatGPT и другие MCP-клиенты отвечают на вопросы о вашей телефонии:

- «Кто вчера звонил и не дозвонился? Мы им перезвонили?»
- «Покажи звонки номера 201 за эту неделю».
- «Транк сейчас в сети? Кто сейчас разговаривает?»
- «Куда идут входящие на основной номер?»

Сервер работает через REST API v3 MikoPBX (`/pbxcore/api/v3`) и **по умолчанию только читает**.

> Статус: MVP (0.1.0). Проверено на MikoPBX 2026.9.5 (официальный Docker-образ).

## Инструменты

| Инструмент | Что делает |
|---|---|
| `check_connection` | Проверяет, что АТС доступна и ключ подходит |
| `list_employees` | Сотрудники: внутренний номер, мобильный, e-mail |
| `get_employee` | Карточка сотрудника (SIP-пароль скрыт) |
| `list_extensions` | Все номера: телефоны, очереди, IVR, конференции, парковка |
| `get_call_history` | История звонков за период с фильтрами (номер, статус, поиск по имени) |
| `get_missed_calls` | Пропущенные, сводка по звонившим и отметка «перезвонили или нет» |
| `get_active_calls` | Текущие разговоры |
| `get_provider_statuses` | Состояние SIP/IAX-провайдеров и задержка |
| `list_incoming_routes` | Правила входящей маршрутизации простым текстом |
| `list_call_queues` | Очереди со стратегией и участниками |
| `get_call_stats_by_provider` | Число звонков и время разговоров по провайдерам |

Действия появляются **только** при `MIKOPBX_ENABLE_WRITE=true`:

| Инструмент | Что делает |
|---|---|
| `create_employee` | Новый сотрудник с SIP-номером; SIP-пароль генерируется и модели не показывается |
| `add_queue_member` / `remove_queue_member` | Добавить или убрать номер из очереди |
| `set_incoming_route_destination` | Направить входящее правило на другой номер, очередь или IVR |

## Безопасность

1. **Отдельный API-ключ только с нужными путями.** В веб-интерфейсе MikoPBX: *Система → API ключи*,
   ключ без полного доступа, права `read` на пути:
   `/api/v3/employees`, `/api/v3/extensions`, `/api/v3/cdr`, `/api/v3/pbx-status`, `/api/v3/providers`,
   `/api/v3/incoming-routes`, `/api/v3/call-queues`.
   Для действий нужен `write` на `/api/v3/employees`, `/api/v3/call-queues`, `/api/v3/incoming-routes`.
2. **Действия выключены**, пока не задан `MIKOPBX_ENABLE_WRITE=true`. Клиент к тому же спрашивает перед каждым вызовом.
3. **Секреты не уходят в модель**: `sip_secret`, пароли и ключи заменяются на `[hidden]`.
4. **Не запускайте сервер на самой АТС.** MikoPBX пропускает запросы с `127.0.0.1` без авторизации и без проверки прав ключа.

## Настройка

| Переменная | Обязательна | Описание |
|---|---|---|
| `MIKOPBX_URL` | да | Адрес веб-интерфейса АТС, например `https://pbx.example.com` |
| `MIKOPBX_API_KEY` | одно из | API-ключ (рекомендуется) |
| `MIKOPBX_LOGIN` + `MIKOPBX_PASSWORD` | одно из | Логин администратора вместо ключа (полные права, для проверки) |
| `MIKOPBX_ENABLE_WRITE` | нет | `true` включает действия |
| `MIKOPBX_INSECURE_TLS` | нет | `true` принимает самоподписанный сертификат АТС (только в доверенной сети) |
| `MIKOPBX_CA_CERT` | нет | Путь к PEM-сертификату, которому доверять |
| `MIKOPBX_TIMEOUT_MS` | нет | Таймаут запроса, по умолчанию 30000 |
| `MCP_HTTP_PORT`, `MCP_HTTP_TOKEN`, `MCP_HTTP_HOST` | нет | Режим HTTP-сервера вместо stdio (для ChatGPT) |

Время в истории звонков — местное время АТС. Даты: `YYYY-MM-DD` или `YYYY-MM-DD HH:MM`.

## Установка и подключение

Нужен Node.js 22.19+. Пока пакета нет в npm, соберите из исходников: `npm ci && npm run build`,
сервер — `dist/index.js`. Docker: `docker build -t mikopbx-mcp .`.

Готовые конфиги для Claude Desktop, Claude Code, Cursor и ChatGPT — в [README.md](README.md#client-setup).
Пример для Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "mikopbx": {
      "command": "node",
      "args": ["/path/to/mikopbx-mcp/dist/index.js"],
      "env": {
        "MIKOPBX_URL": "https://pbx.example.com",
        "MIKOPBX_API_KEY": "ваш-ключ",
        "MIKOPBX_INSECURE_TLS": "true"
      }
    }
  }
}
```

## Замечания по API MikoPBX 2026.9.5

- `GET /cdr` с датой в ISO-виде (`2026-12-15T00:00:00`) возвращает пустой список, а `2026-12-15 00:00:00` работает. Сервер всегда шлёт второй вариант.
- `GET /extensions?type=...` не фильтрует по `type`; фильтр сделан в сервере.
- Ошибка прав API-ключа приходит как HTTP 401, а не 403.

## Лицензия

MIT
