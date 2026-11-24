/**
 * DcGameComponent: the client-side game script for Doublecrossery,
 * attached to the GameRoot entity. Add the game rules here.
 */
import {Component, component, ExecuteOn, NetworkingService, OnEntityStartEvent, subscribe} from 'meta/worlds';

@component()
export class DcGameComponent extends Component {
  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
  }
}
