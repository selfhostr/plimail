// The Tasks routes and types, from `@plimail/contract` (tasks.*, including the repeat, reminder and manual
// order of #269 and the list rename and delete) and `mail.messageByMessageId` for « Ouvrir le mail ».
import { type CallResult, type RouteById, route } from '@plimail/client';

export const taskRoutes = {
  listLists: route('tasks.listLists'),
  listTasks: route('tasks.listTasks'),
  createTask: route('tasks.createTask'),
  updateTask: route('tasks.updateTask'),
  completeTask: route('tasks.completeTask'),
  deleteTask: route('tasks.deleteTask'),
  createList: route('tasks.createList'),
  renameList: route('tasks.renameList'),
  deleteList: route('tasks.deleteList'),
} as const;

export const messageByMessageId = route('mail.messageByMessageId');

export type Task = CallResult<RouteById<'tasks.listTasks'>>['tasks'][number];
export type TaskList = CallResult<RouteById<'tasks.listLists'>>['lists'][number];
