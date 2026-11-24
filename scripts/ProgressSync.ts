/**
 * ProgressSync: the empty server-side script for Doublecrossery, attached to the
 * networked ProgressSync entity. The entity is networked and left with its default
 * owner, the server, so logic here that subscribes with ExecuteOn.Owner runs on
 * the server. Add progress syncing here.
 */
import {Component, component, NetworkMode} from 'meta/worlds';

@component({networkedRequirement: NetworkMode.Networked})
export class ProgressSync extends Component {}
