from django.contrib import admin

from .models import JournalEntry, JournalLine


class LedgerAdmin(admin.ModelAdmin):
    """Journal writes require balanced lines and the service/API transition checks."""

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


class JournalLineInline(admin.TabularInline):
    model = JournalLine
    extra = 0
    can_delete = False
    autocomplete_fields = ['account']


@admin.register(JournalEntry)
class JournalEntryAdmin(LedgerAdmin):
    list_display = ('entry_number', 'date', 'description', 'status', 'created_by')
    list_filter = ('status', 'date')
    search_fields = ('entry_number', 'description')
    readonly_fields = ('created_by',)
    inlines = [JournalLineInline]
    date_hierarchy = 'date'


@admin.register(JournalLine)
class JournalLineAdmin(LedgerAdmin):
    list_display = ('entry', 'account', 'debit', 'credit', 'reference')
    list_filter = ('entry__status', 'account')
    search_fields = ('entry__entry_number', 'entry__description', 'account__name', 'reference')
    autocomplete_fields = ['entry', 'account']
