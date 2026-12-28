// The CardDAV and CalDAV-task clients the address book and task routes call. Built once per app from the
// injected services: CardDAV over its own guarded transport (CARDDAV_READ_ONLY), tasks over the calendar
// transport (CALDAV_READ_ONLY, as tasks live on the CalDAV accounts). Tests inject in-memory doubles
// through `AppDeps.remoteDav`; the lab test runs the real clients against Radicale.
import { CarddavClient } from '@plimail/carddav';
import { TasksClient } from '@plimail/tasks';
import { privateAnyPort } from '../calendar/transport.ts';
import type { AppDeps } from '../env.ts';
import { carddavTransport } from './transport.ts';

export type CarddavApi = Pick<
  CarddavClient,
  | 'discover'
  | 'listAddressBooks'
  | 'syncAddressBook'
  | 'createCard'
  | 'getCreated'
  | 'updateCard'
  | 'deleteCard'
>;

export type TasksApi = Pick<
  TasksClient,
  | 'discoverTaskLists'
  | 'createTaskList'
  | 'updateTaskList'
  | 'deleteTaskList'
  | 'syncTaskList'
  | 'getTask'
  | 'createTask'
  | 'updateTask'
  | 'completeTask'
  | 'deleteTask'
>;

export type RemoteDavClients = { carddav: CarddavApi; tasks: TasksApi };

const built = new WeakMap<AppDeps, RemoteDavClients>();

export function remoteDavClients(deps: AppDeps): RemoteDavClients {
  if (deps.remoteDav) return deps.remoteDav;
  let clients = built.get(deps);
  if (!clients) {
    const anyPort = () => privateAnyPort(deps.mailAccounts);
    clients = {
      carddav: new CarddavClient(carddavTransport(deps.mailAccounts.resolveHost, anyPort)),
      tasks: new TasksClient(deps.calendar.transport),
    };
    built.set(deps, clients);
  }
  return clients;
}
