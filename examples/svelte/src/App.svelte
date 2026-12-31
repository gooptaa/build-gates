<script>
import { env } from 'build-gates/compile-time';
import NewPanel from './NewPanel.svelte';
import OldPanel from './OldPanel.svelte';
</script>

{#if env('qa')}
  <NewPanel />
{:else}
  <OldPanel />
{/if}
