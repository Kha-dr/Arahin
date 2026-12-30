<script lang="ts">
  import type { ManeuverType } from '../engine/types';

  export let maneuver: ManeuverType | undefined = 'STRAIGHT';
  export let size: number = 22;

  $: activeManeuver = maneuver ?? 'STRAIGHT';
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  class="hud-tbt-svg"
  aria-hidden="true"
>
  {#if activeManeuver === 'TURN_LEFT'}
    <path
      d="M15 20.5 V12.5 Q15 8.5 11 8.5 H7.5"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="2.5,8.5 9.5,3.5 9.5,13.5" />
  {:else if activeManeuver === 'TURN_RIGHT'}
    <path
      d="M9 20.5 V12.5 Q9 8.5 13 8.5 H16.5"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="21.5,8.5 14.5,3.5 14.5,13.5" />
  {:else if activeManeuver === 'TURN_SLIGHT_LEFT'}
    <path
      d="M14.5 20.5 V15 Q14.5 13 13 11.5 L8.2 6.7"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="4.5,3.0 5.3,10.8 12.3,3.8" />
  {:else if activeManeuver === 'TURN_SLIGHT_RIGHT'}
    <path
      d="M9.5 20.5 V15 Q9.5 13 11 11.5 L15.8 6.7"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="19.5,3.0 18.7,10.8 11.7,3.8" />
  {:else if activeManeuver === 'TURN_SHARP_LEFT'}
    <path
      d="M16.5 20.5 V9.5 Q16.5 5 12.5 9 L7.5 14"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="4.2,17.3 4.9,9.8 11.7,16.6" />
  {:else if activeManeuver === 'TURN_SHARP_RIGHT'}
    <path
      d="M7.5 20.5 V9.5 Q7.5 5 11.5 9 L16.5 14"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="19.8,17.3 19.1,9.8 12.3,16.6" />
  {:else if activeManeuver === 'UTURN_LEFT'}
    <path
      d="M17 20.5 V9 Q17 4 12 4 Q7 4 7 9 V15.5"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="7,20.5 2.2,13.8 11.8,13.8" />
  {:else if activeManeuver === 'UTURN_RIGHT'}
    <path
      d="M7 20.5 V9 Q7 4 12 4 Q17 4 17 9 V15.5"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="17,20.5 12.2,13.8 21.8,13.8" />
  {:else if activeManeuver === 'RAMP_LEFT'}
    <path
      d="M15 20.5 V4.5"
      stroke="currentColor"
      stroke-width="2.6"
      stroke-linecap="round"
      opacity="0.34"
    />
    <path
      d="M15 20.5 V15 Q15 13 12.8 10.8 L8.5 6.5"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="4.8,2.8 5.6,10.4 12.4,3.6" />
  {:else if activeManeuver === 'RAMP_RIGHT'}
    <path
      d="M9 20.5 V4.5"
      stroke="currentColor"
      stroke-width="2.6"
      stroke-linecap="round"
      opacity="0.34"
    />
    <path
      d="M9 20.5 V15 Q9 13 11.2 10.8 L15.5 6.5"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="19.2,2.8 18.4,10.4 11.6,3.6" />
  {:else if activeManeuver === 'FORK_LEFT'}
    <path
      d="M12 13.5 Q12 11 14 9 L18 5"
      stroke="currentColor"
      stroke-width="2.6"
      stroke-linecap="round"
      opacity="0.34"
    />
    <path
      d="M12 20.5 V13.5 Q12 11 10 9 L6.8 5.8"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="3.8,2.8 4.2,9.8 10.8,3.2" />
  {:else if activeManeuver === 'FORK_RIGHT'}
    <path
      d="M12 13.5 Q12 11 10 9 L6 5"
      stroke="currentColor"
      stroke-width="2.6"
      stroke-linecap="round"
      opacity="0.34"
    />
    <path
      d="M12 20.5 V13.5 Q12 11 14 9 L17.2 5.8"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="20.2,2.8 19.8,9.8 13.2,3.2" />
  {:else if activeManeuver === 'ROUNDABOUT'}
    <circle
      cx="12"
      cy="12.5"
      r="4.0"
      stroke="currentColor"
      stroke-width="2.6"
      stroke-linecap="round"
      opacity="0.34"
    />
    <path
      d="M12 21 V16.5 Q16 16.5 16 12.5 Q16 8.5 12 8.5 V5.2"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="12,1.8 7.8,6.8 16.2,6.8" />
  {:else if activeManeuver === 'MERGE'}
    <path
      d="M8.5 20.5 Q8.5 15.5 12 12"
      stroke="currentColor"
      stroke-width="2.6"
      stroke-linecap="round"
      opacity="0.34"
    />
    <path
      d="M15.5 20.5 Q15.5 15.5 12 12 V7.5"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="12,2.5 7,9 17,9" />
  {:else if activeManeuver === 'DEPART'}
    <circle cx="12" cy="18.8" r="2.3" fill="currentColor" />
    <path
      d="M12 15.2 V8"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="12,2.5 7,9 17,9" />
  {:else if activeManeuver === 'DESTINATION'}
    <path
      fill="currentColor"
      d="M12 2.5C8.13 2.5 5 5.63 5 9.5c0 4.95 5.8 10.65 6.45 11.27a.8.8 0 0 0 1.1 0C13.2 20.15 19 14.45 19 9.5 19 5.63 15.87 2.5 12 2.5Z"
    />
    <circle cx="12" cy="9.5" r="2.6" fill="#080a0f" />
  {:else}
    <path
      d="M12 20 V8"
      stroke="currentColor"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <polygon fill="currentColor" points="12,2.5 6.8,9.5 17.2,9.5" />
  {/if}
</svg>
