<script lang="ts">
	import { onMount } from 'svelte';
	import { t } from '#lib/i18n/index.svelte.ts';
	import Code from './Code.svelte';
	import { app } from './state.svelte.ts';

	let origin = $state('https://your-host');
	onMount(() => (origin = location.origin));
	const batched = $derived(app.service?.stamp_mode === 'batched');
	/** With authentication on, every curl call carries the user (curl asks for the password). */
	const curl = $derived(app.service?.authentication === 'password' ? 'curl -u NAME' : 'curl');
</script>

<p class="lead">{t('api.intro')} <a href="/api/v1/openapi.json">{t('api.openapi')}</a></p>
<p class="note">{batched ? t('api.mode.batched') : t('api.mode.instant')}</p>
{#if app.service?.authentication === 'password'}<p class="note">{t('api.auth')}</p>{/if}

<h3>{t('api.example.simple')}</h3>
<Code text={`sha256sum file.pdf | ${curl} --data-binary @- ${origin}/api/v1/stamps`} />
<p class="hint">{t('api.example.simple_note')}</p>

<h3>{t('api.example.ticket')}</h3>
<Code text={`${curl} ${origin}/api/v1/stamps/TICKET > receipt.json`} />

<h3>{t('api.example.several')}</h3>
<Code text={`sha256sum *.pdf | ${curl} --data-binary @- '${origin}/api/v1/stamps?quorum=3&groups=qualified&evidence=anchor.bitcoin'`} />

<h3>{t('api.example.salted')}</h3>
<p class="hint">{t('api.example.salted_note')}</p>
<Code
	text={`FILE=file.pdf
SALT=$(openssl rand -hex 32)
HASH=$(sha256sum "$FILE" | cut -c1-64)
BLIND=$({ printf 'timecassie/v1/blind\\0'; printf %s "$SALT$HASH" | xxd -r -p; } | sha256sum | cut -c1-64)

ANSWER=$(${curl} -s -w '\\n%{http_code}' --data-binary "$BLIND" ${origin}/api/v1/stamps)
CODE=$(tail -n1 <<<"$ANSWER"); BODY=$(sed '$d' <<<"$ANSWER")
if [ "$CODE" = 202 ]; then                       # batched mode: wait for the batch, then fetch by ticket
  URL=${origin}$(jq -r .url <<<"$BODY")
  sleep $(( ($(jq .ready_at_ms <<<"$BODY") - $(date +%s%3N)) / 1000 + 2 ))
  until ANSWER=$(${curl} -s -w '\\n%{http_code}' "$URL"); [ "$(tail -n1 <<<"$ANSWER")" != 202 ]; do sleep 2; done
  CODE=$(tail -n1 <<<"$ANSWER"); BODY=$(sed '$d' <<<"$ANSWER")
fi
[ "$CODE" = 200 ] || [ "$CODE" = 201 ] || { echo "$BODY"; exit 1; }

# keep the salt with the receipt: the same file the page downloads
jq -n --argjson receipt "$BODY" --arg salt "$SALT" --arg name "$FILE" --arg hash "$BLIND" \\
  '{timecassie: 1, receipt: $receipt, blinding: {salt: $salt}, documents: [{name: $name, hash: $hash}]}' > "$FILE.receipt.json"`}
/>
<p class="hint">{t('api.example.verify_note')}</p>
<Code text={`node cli/verify.ts "file.pdf.receipt.json" --file file.pdf`} />

<h3>{t('api.example.json')}</h3>
<Code
	text={`${curl} -H 'Content-Type: application/json' ${origin}/api/v1/stamps -d '{
  "hashes": ["'$(sha256sum a.pdf | cut -c1-64)'", "'$(sha256sum b.pdf | cut -c1-64)'"],
  "quorum": 3, "groups": ["qualified"], "evidence": ["anchor.bitcoin"], "on_shortfall": "fail"
}'`}
/>
