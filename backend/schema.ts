export interface ProjectRow {
  id: string;
  name: string;
  description: string;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

export interface ProjectMemberRow {
  project_id: string;
  user_id: string;
  role: 'owner' | 'member';
  created_at: Date;
}

export interface BoardRow {
  id: string;
  project_id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
}

export interface ColumnRow {
  id: string;
  board_id: string;
  title: string;
  position: number;
  created_at: Date;
  updated_at: Date;
}

export interface CardRow {
  id: string;
  column_id: string;
  title: string;
  description: string;
  position: number;
  created_by: string;
  assignee_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface AttachmentRow {
  id: string;
  card_id: string;
  object_key: string;
  file_name: string;
  content_type: string;
  size_bytes: number;
  created_by: string;
  created_at: Date;
}

export interface AssignedTaskRow {
  id: string;
  title: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
  columnId: string;
  columnTitle: string;
  projectId: string;
  projectName: string;
}

export interface BoardSnapshot {
  id: string;
  projectId: string;
  title: string;
  columns: Array<{
    id: string;
    title: string;
    order: number;
    cards: Array<{
      id: string;
      title: string;
      description: string;
      columnId: string;
      order: number;
      assigneeId: string | null;
      createdAt: string;
      updatedAt: string;
      attachments: Array<{
        id: string;
        name: string;
        type: string;
        size: number;
      }>;
    }>;
  }>;
}
