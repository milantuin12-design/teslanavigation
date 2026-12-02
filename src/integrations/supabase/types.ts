export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      admin_audit_log: {
        Row: {
          action: string
          created_at: string
          details: NonNullable<Json>
          id: string
          target_count: number
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          created_at?: string
          details?: NonNullable<Json>
          id?: string
          target_count?: number
          user_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          details?: NonNullable<Json>
          id?: string
          target_count?: number
          user_id?: string | null
        }
        Relationships: []
      }
      charger_changes: {
        Row: {
          action: string
          changed_by: string | null
          changed_fields: NonNullable<Json>
          charger_id: string | null
          charger_name: string
          created_at: string
          id: string
        }
        ComputedFields: never
        Insert: {
          action?: string
          changed_by?: string | null
          changed_fields?: NonNullable<Json>
          charger_id?: string | null
          charger_name?: string
          created_at?: string
          id?: string
        }
        Update: {
          action?: string
          changed_by?: string | null
          changed_fields?: NonNullable<Json>
          charger_id?: string | null
          charger_name?: string
          created_at?: string
          id?: string
        }
        Relationships: []
      }
      charger_owners: {
        Row: {
          contact: string | null
          created_at: string
          description: string | null
          id: string
          logo_url: string | null
          name: string
          notes: string | null
          updated_at: string
          website: string | null
        }
        ComputedFields: never
        Insert: {
          contact?: string | null
          created_at?: string
          description?: string | null
          id?: string
          logo_url?: string | null
          name: string
          notes?: string | null
          updated_at?: string
          website?: string | null
        }
        Update: {
          contact?: string | null
          created_at?: string
          description?: string | null
          id?: string
          logo_url?: string | null
          name?: string
          notes?: string | null
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      charger_reports: {
        Row: {
          admin_note: string | null
          category: string
          charger_id: string | null
          charger_name: string | null
          contact_email: string | null
          created_at: string
          id: string
          lat: number | null
          lng: number | null
          message: string
          photos: string[]
          status: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          admin_note?: string | null
          category?: string
          charger_id?: string | null
          charger_name?: string | null
          contact_email?: string | null
          created_at?: string
          id?: string
          lat?: number | null
          lng?: number | null
          message: string
          photos?: string[]
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          admin_note?: string | null
          category?: string
          charger_id?: string | null
          charger_name?: string | null
          contact_email?: string | null
          created_at?: string
          id?: string
          lat?: number | null
          lng?: number | null
          message?: string
          photos?: string[]
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "charger_reports_charger_id_fkey"
            columns: ["charger_id"]
            isOneToOne: false
            referencedRelation: "superchargers"
            referencedColumns: ["id"]
          },
        ]
      }
      languages: {
        Row: {
          code: string
          created_at: string
          enabled: boolean
          is_default: boolean
          name: string
          native_name: string
          rtl: boolean
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          code: string
          created_at?: string
          enabled?: boolean
          is_default?: boolean
          name: string
          native_name: string
          rtl?: boolean
          sort_order?: number
          updated_at?: string
        }
        Update: {
          code?: string
          created_at?: string
          enabled?: boolean
          is_default?: boolean
          name?: string
          native_name?: string
          rtl?: boolean
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          blocked: boolean
          created_at: string
          display_name: string | null
          email: string | null
          id: string
          last_active_at: string | null
          route_count: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          blocked?: boolean
          created_at?: string
          display_name?: string | null
          email?: string | null
          id: string
          last_active_at?: string | null
          route_count?: number
          updated_at?: string
        }
        Update: {
          blocked?: boolean
          created_at?: string
          display_name?: string | null
          email?: string | null
          id?: string
          last_active_at?: string | null
          route_count?: number
          updated_at?: string
        }
        Relationships: []
      }
      report_messages: {
        Row: {
          body: string
          created_at: string
          id: string
          is_admin: boolean
          report_id: string
          sender_id: string | null
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          id?: string
          is_admin?: boolean
          report_id: string
          sender_id?: string | null
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          is_admin?: boolean
          report_id?: string
          sender_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "report_messages_report_id_fkey"
            columns: ["report_id"]
            isOneToOne: false
            referencedRelation: "charger_reports"
            referencedColumns: ["id"]
          },
        ]
      }
      saved_routes: {
        Row: {
          battery_percent: number
          charger_ids: string[]
          created_at: string
          end_address: string | null
          end_lat: number
          end_lng: number
          id: string
          model_name: string
          name: string
          payload: NonNullable<Json>
          route_type: string
          share_token: string | null
          shared: boolean
          start_address: string | null
          start_lat: number
          start_lng: number
          time_mode: string
          total_distance_km: number | null
          total_time_min: number | null
          trailer_mode: boolean
          trailer_reduction: number
          updated_at: string
          user_id: string
          weather_mode: string
        }
        ComputedFields: never
        Insert: {
          battery_percent: number
          charger_ids?: string[]
          created_at?: string
          end_address?: string | null
          end_lat: number
          end_lng: number
          id?: string
          model_name: string
          name: string
          payload?: NonNullable<Json>
          route_type?: string
          share_token?: string | null
          shared?: boolean
          start_address?: string | null
          start_lat: number
          start_lng: number
          time_mode?: string
          total_distance_km?: number | null
          total_time_min?: number | null
          trailer_mode?: boolean
          trailer_reduction?: number
          updated_at?: string
          user_id: string
          weather_mode?: string
        }
        Update: {
          battery_percent?: number
          charger_ids?: string[]
          created_at?: string
          end_address?: string | null
          end_lat?: number
          end_lng?: number
          id?: string
          model_name?: string
          name?: string
          payload?: NonNullable<Json>
          route_type?: string
          share_token?: string | null
          shared?: boolean
          start_address?: string | null
          start_lat?: number
          start_lng?: number
          time_mode?: string
          total_distance_km?: number | null
          total_time_min?: number | null
          trailer_mode?: boolean
          trailer_reduction?: number
          updated_at?: string
          user_id?: string
          weather_mode?: string
        }
        Relationships: []
      }
      site_updates: {
        Row: {
          body: string | null
          created_at: string
          id: string
          image_url: string | null
          importance: string
          published_at: string
          title: string
          updated_at: string
          visible: boolean
        }
        ComputedFields: never
        Insert: {
          body?: string | null
          created_at?: string
          id?: string
          image_url?: string | null
          importance?: string
          published_at?: string
          title: string
          updated_at?: string
          visible?: boolean
        }
        Update: {
          body?: string | null
          created_at?: string
          id?: string
          image_url?: string | null
          importance?: string
          published_at?: string
          title?: string
          updated_at?: string
          visible?: boolean
        }
        Relationships: []
      }
      superchargers: {
        Row: {
          charger_configs: NonNullable<Json>
          city: string | null
          closing_time: string | null
          closure: NonNullable<Json>
          construction: NonNullable<Json>
          country: string
          data_source: string
          hidden: boolean
          id: string
          in_parking_garage: boolean
          is_available: boolean
          last_updated: string | null
          lat: number
          lng: number
          low_speed: boolean
          max_speed_kw: number | null
          name: string
          notes: string | null
          occupied_stalls: number | null
          opening_hours: NonNullable<Json>
          opening_time: string | null
          owner_id: string | null
          owner_name: string | null
          parking_blocks: NonNullable<Json>
          parking_fee: boolean
          parking_fee_amount: number | null
          parking_free_minutes: number | null
          parking_per_euro: number | null
          parking_per_minutes: number | null
          peak_hours: string | null
          permanently_closed_at: string | null
          photos: string[]
          planned_upgrade: NonNullable<Json>
          price_blocks: Json | null
          price_currency: string
          price_per_kwh: number | null
          price_per_kwh_peak: number | null
          province: string | null
          published: boolean
          reopen_at: string | null
          source_ref: string | null
          source_updated_at: string | null
          stall_states: NonNullable<Json>
          stall_types: string | null
          status: string
          total_stalls: number | null
          trailer_friendly: boolean
          updated_at: string
          versions: string[] | null
          voting: NonNullable<Json>
          works: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          charger_configs?: NonNullable<Json>
          city?: string | null
          closing_time?: string | null
          closure?: NonNullable<Json>
          construction?: NonNullable<Json>
          country: string
          data_source?: string
          hidden?: boolean
          id?: string
          in_parking_garage?: boolean
          is_available?: boolean
          last_updated?: string | null
          lat: number
          lng: number
          low_speed?: boolean
          max_speed_kw?: number | null
          name: string
          notes?: string | null
          occupied_stalls?: number | null
          opening_hours?: NonNullable<Json>
          opening_time?: string | null
          owner_id?: string | null
          owner_name?: string | null
          parking_blocks?: NonNullable<Json>
          parking_fee?: boolean
          parking_fee_amount?: number | null
          parking_free_minutes?: number | null
          parking_per_euro?: number | null
          parking_per_minutes?: number | null
          peak_hours?: string | null
          permanently_closed_at?: string | null
          photos?: string[]
          planned_upgrade?: NonNullable<Json>
          price_blocks?: Json | null
          price_currency?: string
          price_per_kwh?: number | null
          price_per_kwh_peak?: number | null
          province?: string | null
          published?: boolean
          reopen_at?: string | null
          source_ref?: string | null
          source_updated_at?: string | null
          stall_states?: NonNullable<Json>
          stall_types?: string | null
          status?: string
          total_stalls?: number | null
          trailer_friendly?: boolean
          updated_at?: string
          versions?: string[] | null
          voting?: NonNullable<Json>
          works?: NonNullable<Json>
        }
        Update: {
          charger_configs?: NonNullable<Json>
          city?: string | null
          closing_time?: string | null
          closure?: NonNullable<Json>
          construction?: NonNullable<Json>
          country?: string
          data_source?: string
          hidden?: boolean
          id?: string
          in_parking_garage?: boolean
          is_available?: boolean
          last_updated?: string | null
          lat?: number
          lng?: number
          low_speed?: boolean
          max_speed_kw?: number | null
          name?: string
          notes?: string | null
          occupied_stalls?: number | null
          opening_hours?: NonNullable<Json>
          opening_time?: string | null
          owner_id?: string | null
          owner_name?: string | null
          parking_blocks?: NonNullable<Json>
          parking_fee?: boolean
          parking_fee_amount?: number | null
          parking_free_minutes?: number | null
          parking_per_euro?: number | null
          parking_per_minutes?: number | null
          peak_hours?: string | null
          permanently_closed_at?: string | null
          photos?: string[]
          planned_upgrade?: NonNullable<Json>
          price_blocks?: Json | null
          price_currency?: string
          price_per_kwh?: number | null
          price_per_kwh_peak?: number | null
          province?: string | null
          published?: boolean
          reopen_at?: string | null
          source_ref?: string | null
          source_updated_at?: string | null
          stall_states?: NonNullable<Json>
          stall_types?: string | null
          status?: string
          total_stalls?: number | null
          trailer_friendly?: boolean
          updated_at?: string
          versions?: string[] | null
          voting?: NonNullable<Json>
          works?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "superchargers_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "charger_owners"
            referencedColumns: ["id"]
          },
        ]
      }
      translations: {
        Row: {
          created_at: string
          id: string
          key: string
          lang_code: string
          updated_at: string
          value: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          key: string
          lang_code: string
          updated_at?: string
          value: string
        }
        Update: {
          created_at?: string
          id?: string
          key?: string
          lang_code?: string
          updated_at?: string
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "translations_lang_code_fkey"
            columns: ["lang_code"]
            isOneToOne: false
            referencedRelation: "languages"
            referencedColumns: ["code"]
          },
        ]
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      vehicle_models: {
        Row: {
          battery_kwh: number | null
          brand: string
          connectors: string[]
          consumption_kwh100: number | null
          created_at: string
          id: string
          image_url: string | null
          max_charge_kw: number | null
          model: string
          notes: string | null
          published: boolean
          range_km: number | null
          trim: string | null
          updated_at: string
          usable_kwh: number | null
          year_from: number | null
          year_to: number | null
        }
        ComputedFields: never
        Insert: {
          battery_kwh?: number | null
          brand?: string
          connectors?: string[]
          consumption_kwh100?: number | null
          created_at?: string
          id?: string
          image_url?: string | null
          max_charge_kw?: number | null
          model: string
          notes?: string | null
          published?: boolean
          range_km?: number | null
          trim?: string | null
          updated_at?: string
          usable_kwh?: number | null
          year_from?: number | null
          year_to?: number | null
        }
        Update: {
          battery_kwh?: number | null
          brand?: string
          connectors?: string[]
          consumption_kwh100?: number | null
          created_at?: string
          id?: string
          image_url?: string | null
          max_charge_kw?: number | null
          model?: string
          notes?: string | null
          published?: boolean
          range_km?: number | null
          trim?: string | null
          updated_at?: string
          usable_kwh?: number | null
          year_from?: number | null
          year_to?: number | null
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      auto_reopen_chargers: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
    }
    Enums: {
      app_role: "admin" | "user"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "user"],
    },
  },
} as const
