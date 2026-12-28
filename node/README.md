# @minivoco/node

```sh
npm install @minivoco/node
```

```ts
import { MiniVoco } from '@minivoco/node'

const client = new MiniVoco({ apiKey: process.env.MINIVOCO_API_KEY })
const { data: call } = await client.calls.create({ from: '+37052000000', to: '+37060000000', application_id: 'app_…' })
```

Keep the API key on your server. Errors are `MiniVocoError` with `status`, `code` and `requestId`.
