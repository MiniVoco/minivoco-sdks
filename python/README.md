# minivoco

```sh
pip install minivoco
```

```python
from minivoco import MiniVoco, MiniVocoError

client = MiniVoco()  # reads MINIVOCO_API_KEY
call = client.calls.create({"from": "+37052000000", "to": "+37060000000", "application_id": "app_..."})
```

Methods return the API's JSON as dicts. Errors are `MiniVocoError` with `status`, `code` and `request_id`. A query parameter named like a Python keyword takes a trailing underscore: `client.insights.report(from_="2026-11-01")`.
