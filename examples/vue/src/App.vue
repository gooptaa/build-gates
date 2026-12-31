<script setup>
import { env } from 'build-gates/compile-time';
import NewPanel from './NewPanel.vue';
import OldPanel from './OldPanel.vue';
</script>

<template>
  <NewPanel v-if="env('qa')" />
  <OldPanel v-else />
</template>
