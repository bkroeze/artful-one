from django.db import migrations


def create_blood_lotus(apps, schema_editor):
    Animation = apps.get_model("sketches", "Animation")
    Animation.objects.using(schema_editor.connection.alias).get_or_create(
        slug="blood-lotus", defaults={"name": "Blood Lotus", "is_draft": False}
    )


class Migration(migrations.Migration):
    dependencies = [("sketches", "0004_working_sketches")]

    operations = [migrations.RunPython(create_blood_lotus, migrations.RunPython.noop)]
