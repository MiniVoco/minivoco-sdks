# MiniVoco for Go

```sh
go get github.com/minivoco/minivoco-sdks/go
```

```go
import minivoco "github.com/minivoco/minivoco-sdks/go"

c := minivoco.New("") // reads MINIVOCO_API_KEY
app := "app_..."
call, err := c.Calls.Create(ctx, minivoco.CreateCall{From: "+37052000000", To: "+37060000000", ApplicationID: &app})
var apiErr *minivoco.Error
if errors.As(err, &apiErr) { log.Println(apiErr.Code, apiErr.RequestID) }
```

Required fields are plain values and optional fields are pointers. API reference: https://doc.minivoco.com
